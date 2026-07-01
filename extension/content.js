/**
 * Content Script - LinkedIn Profile & Job Description Scraper
 * Injected into LinkedIn pages to extract structured profile and job data.
 *
 * Strategy (v3 - fixed section matching):
 *   1. Extract name/headline from page title + top card
 *   2. Find sections by h2 text only (no broad class selectors)
 *   3. Use startsWith matching to avoid false positives
 *   4. Smart item text extraction with deduplication
 *
 * Communicates with popup.js via chrome.runtime.onMessage.
 */

(() => {
  "use strict";

  // ─── Utility Helpers ────────────────────────────────────────────────

  /** Safely get trimmed text from first matching CSS selector. */
  function getText(selectors, root = document, fallback = "") {
    const selectorList = Array.isArray(selectors) ? selectors : [selectors];
    for (const sel of selectorList) {
      try {
        const el = root.querySelector(sel);
        if (el && el.innerText.trim()) return el.innerText.trim();
      } catch (_) { /* invalid selector, skip */ }
    }
    return fallback;
  }

  /** Detect page type based on URL. */
  function getPageType() {
    const url = window.location.href;
    if (url.includes("/jobs/view/") || url.includes("/jobs/collections/") || url.includes("/jobs/search/")) {
      return "job";
    }
    if (url.includes("/in/")) {
      return "profile";
    }
    return "unknown";
  }

  /**
   * Programmatically scroll the page to trigger LinkedIn's lazy-loading.
   * Scrolls ALL possible containers (window, body, main, scaffold) slowly
   * to give LinkedIn's AJAX time to fetch and render each section.
   * Does NOT scroll back to top — caller scrolls back after scraping.
   */
  async function autoScroll(step = 700, delay = 280) {
    // Collect every plausible scrollable container
    const extraTargets = [
      document.querySelector("main"),
      document.querySelector(".scaffold-layout__main"),
      document.querySelector("[class*='scaffold-layout__main']"),
      document.querySelector(".application-outlet"),
      document.querySelector("[class*='application-outlet']"),
      document.body,
      document.documentElement,
      document.scrollingElement,
    ].filter(Boolean);

    const pageHeight = Math.max(
      document.body.scrollHeight,
      document.documentElement.scrollHeight
    );

    for (let pos = 0; pos <= pageHeight + step; pos += step) {
      // Scroll window
      window.scrollTo(0, pos);
      // Also set scrollTop on every container
      for (const t of extraTargets) {
        try { t.scrollTop = pos; } catch (_) {}
      }
      // Dispatch scroll events to trigger Intersection Observers
      document.dispatchEvent(new Event("scroll", { bubbles: true }));
      window.dispatchEvent(new Event("scroll", { bubbles: true }));

      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    // Wait extra time for AJAX responses and React re-renders
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }

  // ─── Section Finder (v3 - Fixed) ────────────────────────────────────

  /**
   * Find a LinkedIn profile section by its h2 header text.
   * Uses broad `:scope h2` to handle all LinkedIn DOM structures.
   * Uses startsWith matching and prefers the smallest matching section.
   */
  function findSection(headerTexts) {
    const searchTerms = headerTexts.map(t => t.toLowerCase().trim());
    const allSections = document.querySelectorAll("section");

    let bestMatch = null;
    let bestSize = Infinity;

    for (const section of allSections) {
      // Broad: match ANY h2 inside the section (covers all LinkedIn DOM variants)
      const headers = section.querySelectorAll("h2");

      for (const h of headers) {
        const rawText = (h.innerText || h.textContent || "").trim();
        if (!rawText) continue;
        // Deduplicate repeated text (e.g. "Experience\nExperience" from aria spans)
        const text = [...new Set(rawText.toLowerCase().split("\n").map(s => s.trim()).filter(Boolean))].join(" ");

        const matches = searchTerms.some(term => text.startsWith(term));
        if (matches) {
          const size = section.innerHTML.length;
          if (size < bestSize) {
            bestMatch = section;
            bestSize = size;
          }
        }
      }
    }

    return bestMatch;
  }

  /**
   * Get top-level list items from a LinkedIn profile section.
   * LinkedIn renders items as <li> children of the first <ul> in the section.
   * We find that ul and return its direct <li> children.
   */
  function getSectionItems(section) {
    if (!section) return [];

    // Strategy 1: Find the first meaningful ul and return its direct li children.
    // This is LinkedIn's standard rendering for all profile sections.
    const allUls = section.querySelectorAll("ul");
    for (const ul of allUls) {
      const lis = Array.from(ul.children).filter(el => el.tagName === "LI");
      if (lis.length > 0) {
        // Make sure this ul is a real content list (not a nav/sub-menu)
        // by checking the li count is reasonable
        if (lis.length >= 1 && lis.length <= 50) {
          return lis;
        }
      }
    }

    // Strategy 2: Direct class-based selectors as fallback
    const classSelectors = [
      "li.artdeco-list__item",
      "li.pvs-list__paged-list-item",
      "li[class*='pvs-list__item']",
      "li[class*='artdeco-list']",
    ];
    for (const sel of classSelectors) {
      try {
        const items = section.querySelectorAll(sel);
        if (items.length > 0) return Array.from(items);
      } catch (_) { /* skip invalid selector */ }
    }

    return [];
  }

  /**
   * Extract visible text lines from a list item.
   * LinkedIn uses span[aria-hidden="true"] for visible text and
   * span.visually-hidden for screen-reader-only text.
   * We collect aria-hidden spans, deduplicate, and filter noise.
   */
  function getItemTexts(item) {
    // Primary: aria-hidden spans — these are the visible text nodes LinkedIn renders
    const ariaSpans = Array.from(item.querySelectorAll('span[aria-hidden="true"]'));

    // Collect unique text values in DOM order
    const texts = [];
    const seen = new Set();

    for (const span of ariaSpans) {
      const text = span.innerText?.trim();
      if (!text || seen.has(text)) continue;
      // Skip single non-alphanumeric characters (dots, bullets, separators)
      if (text.length === 1 && !/[A-Za-z0-9]/.test(text)) continue;
      // Skip UI button text
      if (/^(see more|show all|see less|see all|show less)$/i.test(text)) continue;
      seen.add(text);
      texts.push(text);
    }

    // Fallback: if no aria-hidden spans found, try innerText of the whole item
    // and split by newlines
    if (texts.length === 0) {
      const rawLines = (item.innerText || "").split("\n")
        .map(l => l.trim())
        .filter(l => l.length > 0);
      for (const line of rawLines) {
        if (!seen.has(line) && !/^(see more|show|·)$/i.test(line)) {
          seen.add(line);
          texts.push(line);
        }
      }
    }

    return texts;
  }

  // ─── Profile Scraping ──────────────────────────────────────────────

  function scrapeProfile() {
    const profile = {
      name: "",
      email: "",
      phone: "",
      address: "",
      linkedIn: window.location.href.split("?")[0],
      github: "",
      headline: "",
      summary: "",
      education: [],
      experience: [],
      projects: [],
      technicalSkills: [],
      certifications: [],
      volunteer: [],
      languages: [],
      references: [],
      honors_awards: [],
      _debug: { method: "dom-v3", sectionsFound: [], selectorHits: {} },
    };

    // ─── Name ────────────────────────────────────────────────────
    // Try DOM selectors first
    profile.name = getText([
      "h1.text-heading-xlarge",
      ".text-heading-xlarge",
      "h1.top-card-layout__title",
      ".pv-top-card--list .text-heading-xlarge",
      "[data-anonymize='person-name']",
      "h1",
    ]);

    // Fallback: extract from page title ("Name - Title | LinkedIn" or "Name | LinkedIn")
    if (!profile.name) {
      const title = document.title || "";
      const match = title.match(/^(.+?)(?:\s*[-–|]\s*|$)/);
      if (match && match[1] && !match[1].toLowerCase().includes("linkedin")) {
        profile.name = match[1].trim();
        profile._debug.selectorHits.name = "document.title";
      }
    }

    // Fallback: scan top sections for the name in h2
    if (!profile.name) {
      const sections = document.querySelectorAll("section");
      for (const section of sections) {
        const h2 = section.querySelector("h2");
        if (h2) {
          const text = h2.innerText?.trim();
          // A name should be 2-5 words, no special chars
          if (text && text.split(/\s+/).length >= 2 && text.split(/\s+/).length <= 6 && !/[0-9@#$]/.test(text)) {
            // Skip known non-name headers
            if (!/^(about|experience|education|skills|projects|activity|analytics|suggested|interests|people)/i.test(text)) {
              profile.name = text;
              profile._debug.selectorHits.name = "h2-scan";
              break;
            }
          }
        }
      }
    }

    if (profile.name) {
      profile._debug.selectorHits.name = profile._debug.selectorHits.name || "dom-selector";
    }

    // ─── Headline ────────────────────────────────────────────────
    profile.headline = getText([
      ".text-body-medium.break-words",
      ".top-card-layout__headline",
      ".pv-top-card--list .text-body-medium",
      "[data-anonymize='headline']",
    ]);

    // Fallback: extract from page title ("Name - Headline | LinkedIn")
    if (!profile.headline) {
      const title = document.title || "";
      const parts = title.split(/\s*[-–|]\s*/);
      if (parts.length >= 2 && !parts[1].toLowerCase().includes("linkedin")) {
        profile.headline = parts[1].trim();
        profile._debug.selectorHits.headline = "document.title";
      }
    }

    // ─── Location / Address ──────────────────────────────────────
    profile.address = getText([
      ".text-body-small.inline.t-black--light.break-words",
      ".pv-top-card--list .text-body-small.inline",
      ".top-card__subline-item",
      "[data-anonymize='location']",
      "span.t-black--light.break-words",
    ]);

    // ─── About / Summary ─────────────────────────────────────────
    profile.summary = scrapeAbout(profile._debug);

    // ─── Experience ──────────────────────────────────────────────
    const expSection = findSection(["experience"]);
    if (expSection) {
      profile._debug.sectionsFound.push("experience");
      profile.experience = scrapeExperience(expSection);
    }

    // ─── Education ───────────────────────────────────────────────
    const eduSection = findSection(["education"]);
    if (eduSection) {
      profile._debug.sectionsFound.push("education");
      profile.education = scrapeEducation(eduSection);
    }

    // ─── Skills ──────────────────────────────────────────────────
    const skillsSection = findSection(["skills"]);
    if (skillsSection) {
      profile._debug.sectionsFound.push("skills");
      profile.technicalSkills = scrapeSkills(skillsSection);
    }

    // ─── Certifications ──────────────────────────────────────────
    const certSection = findSection(["licenses", "certifications"]);
    if (certSection) {
      profile._debug.sectionsFound.push("certifications");
      profile.certifications = scrapeGenericList(certSection, ["title", "organization", "date"]);
    }

    // ─── Volunteer ───────────────────────────────────────────────
    const volSection = findSection(["volunteer"]);
    if (volSection) {
      profile._debug.sectionsFound.push("volunteer");
      profile.volunteer = scrapeGenericList(volSection, ["title", "organization", "duration", "description"]);
    }

    // ─── Languages ───────────────────────────────────────────────
    const langSection = findSection(["languages"]);
    if (langSection) {
      profile._debug.sectionsFound.push("languages");
      const items = getSectionItems(langSection);
      profile.languages = items.map(item => {
        const texts = getItemTexts(item);
        return { language: texts[0] || "", proficiency: texts[1] || "" };
      }).filter(l => l.language);
    }

    // ─── Projects ────────────────────────────────────────────────
    const projSection = findSection(["projects"]);
    if (projSection) {
      profile._debug.sectionsFound.push("projects");
      profile.projects = scrapeGenericList(projSection, ["title", "description", "duration"]);
    }

    // ─── Honors & Awards ─────────────────────────────────────────
    const awardsSection = findSection(["honors", "awards"]);
    if (awardsSection) {
      profile._debug.sectionsFound.push("honors_awards");
      profile.honors_awards = scrapeGenericList(awardsSection, ["title", "organization", "date"]);
    }

    return profile;
  }

  // ─── Section-Specific Scrapers ─────────────────────────────────────

  function scrapeAbout(debug) {
    const aboutSection = findSection(["about"]);
    if (!aboutSection) return "";
    debug.sectionsFound.push("about");

    // Try specific content selectors
    const contentSelectors = [
      ".inline-show-more-text",
      ".pv-shared-text-with-see-more span[aria-hidden='true']",
      ".display-flex.full-width span[aria-hidden='true']",
      ".pvs-list__outer-container span[aria-hidden='true']",
    ];

    for (const sel of contentSelectors) {
      const el = aboutSection.querySelector(sel);
      if (el) {
        const text = el.innerText.trim();
        // Must be substantial text (not just a button label)
        if (text.length > 30) {
          debug.selectorHits.about = sel;
          return text;
        }
      }
    }

    // Fallback: get all spans with aria-hidden in the section
    const spans = aboutSection.querySelectorAll('span[aria-hidden="true"]');
    const texts = [];
    for (const span of spans) {
      const t = span.innerText?.trim();
      if (t && t.length > 20) texts.push(t);
    }
    if (texts.length > 0) {
      debug.selectorHits.about = "aria-hidden-spans";
      return texts.join("\n");
    }

    // Last fallback: section text MINUS the header
    const h2 = aboutSection.querySelector("h2");
    const headerText = h2?.innerText?.trim() || "";
    let fullText = aboutSection.innerText.trim();
    // Remove the header text from the beginning
    if (headerText && fullText.startsWith(headerText)) {
      fullText = fullText.substring(headerText.length).trim();
    }
    // Limit to first 1000 chars to avoid dumping entire page
    if (fullText.length > 1000) {
      fullText = fullText.substring(0, 1000) + "…";
    }
    // Only use if it looks like real about content (not nav/noise)
    if (fullText.length > 30 && fullText.length < 3000) {
      debug.selectorHits.about = "section-text-fallback";
      return fullText;
    }

    return "";
  }

  function scrapeExperience(section) {
    const items = getSectionItems(section);
    const results = [];

    for (const item of items) {
      const texts = getItemTexts(item);
      if (texts.length === 0) continue;

      // Check if this item has nested sub-items (multi-role at same company)
      // LinkedIn renders multiple roles at one company as a nested <ul> inside the li
      const nestedUls = item.querySelectorAll("ul");
      let nestedItems = [];
      for (const nul of nestedUls) {
        const nlis = Array.from(nul.children).filter(el => el.tagName === "LI");
        if (nlis.length > 1) { nestedItems = nlis; break; }
      }

      if (nestedItems.length > 1) {
        // Multi-role: first text is typically the company name
        const company = texts[0] || "";
        for (const nested of nestedItems) {
          const nestedTexts = getItemTexts(nested);
          if (nestedTexts.length > 0) {
            results.push({
              title: nestedTexts[0] || "",
              company: company,
              duration: findDuration(nestedTexts) || "",
              description: extractDescription(nestedTexts) || "",
            });
          }
        }
      } else {
        // Single role — texts[0]=title, texts[1]=company, remaining=duration+description
        results.push({
          title: texts[0] || "",
          company: texts[1] || "",
          duration: findDuration(texts.slice(2)) || findDuration(texts) || "",
          description: extractDescription(texts.slice(2)) || "",
        });
      }
    }
    return results.filter(e => e.title);
  }

  function scrapeEducation(section) {
    const items = getSectionItems(section);
    return items.map(item => {
      const texts = getItemTexts(item);
      // texts[0] = institution name, texts[1] = degree, remaining = duration/grade
      return {
        institution: texts[0] || "",
        degree: texts[1] || "",
        duration: findDuration(texts.slice(2)) || findDuration(texts) || "",
      };
    }).filter(e => e.institution);
  }

  function scrapeSkills(section) {
    const items = getSectionItems(section);
    const skills = [];
    const seen = new Set();

    for (const item of items) {
      const texts = getItemTexts(item);
      if (texts[0] && texts[0].length < 80 && !texts[0].match(/^\d/)) {
        const skill = texts[0].trim();
        // Skip noise like endorsement counts, "Show all" buttons
        if (/^(show|see|\d+ endorsement)/i.test(skill)) continue;
        if (!seen.has(skill.toLowerCase())) {
          seen.add(skill.toLowerCase());
          skills.push(skill);
        }
      }
    }

    // Fallback: broader span scan within the section
    if (skills.length === 0) {
      const allSpans = section.querySelectorAll('span[aria-hidden="true"]');
      for (const span of allSpans) {
        const text = span.innerText?.trim();
        if (text && text.length > 1 && text.length < 60 && !text.match(/^\d/) && !/endorsement|show|see/i.test(text)) {
          const lower = text.toLowerCase();
          if (!seen.has(lower)) {
            seen.add(lower);
            skills.push(text);
          }
        }
      }
    }

    return skills;
  }

  function scrapeGenericList(section, fieldNames) {
    const items = getSectionItems(section);
    return items.map(item => {
      const texts = getItemTexts(item);
      const obj = {};
      fieldNames.forEach((field, i) => {
        // For certifications: title=texts[0], organization=texts[1], date=findDuration or texts[2]
        if (field === "date") {
          obj[field] = findDuration(texts) || texts[i] || "";
        } else {
          obj[field] = texts[i] || "";
        }
      });
      return obj;
    }).filter(item => {
      return Object.values(item).some(v => v && v.length > 0);
    });
  }

  // ─── Text Analysis Helpers ─────────────────────────────────────────

  /** Find a duration string in text array. */
  function findDuration(texts) {
    const durationPattern = /\d{4}\s*[-–—]\s*(present|\d{4}|current)/i;
    const monthYearPattern = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{4}/i;
    const timeSpanPattern = /\d+\s*(yr|year|mo|month|week)/i;

    for (const text of texts) {
      if (durationPattern.test(text)) return text;
      if (monthYearPattern.test(text) && /[-–—]/.test(text)) return text;
    }
    for (const text of texts) {
      if (timeSpanPattern.test(text)) return text;
    }
    return "";
  }

  /** Extract description text (longer entries that aren't titles/durations). */
  function extractDescription(texts) {
    return texts.filter(t => {
      if (t.length < 30) return false;
      if (/^\d{4}\s*[-–]/.test(t)) return false;
      if (/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(t)) return false;
      return true;
    }).join(". ");
  }

  // ─── Job Description Scraping ──────────────────────────────────────

  function scrapeJobDescription() {
    const job = {
      Position: "",
      Company: "",
      Location: "",
      "About The Role": "",
      "Key Responsibilities": [],
    };

    job.Position = getText([
      ".job-details-jobs-unified-top-card__job-title h1",
      ".job-details-jobs-unified-top-card__job-title a",
      ".t-24.job-details-jobs-unified-top-card__job-title",
      ".jobs-unified-top-card__job-title",
      ".top-card-layout__title",
      "h1.t-24",
      "h1",
    ]);

    job.Company = getText([
      ".job-details-jobs-unified-top-card__company-name a",
      ".job-details-jobs-unified-top-card__company-name",
      ".jobs-unified-top-card__company-name a",
      ".topcard__org-name-link",
    ]);

    job.Location = getText([
      ".job-details-jobs-unified-top-card__bullet",
      ".jobs-unified-top-card__bullet",
      ".topcard__flavor--bullet",
    ]);

    const descSelectors = [
      ".jobs-description__content .jobs-box__html-content",
      ".jobs-description-content__text",
      ".jobs-description__content",
      "#job-details",
      ".description__text",
    ];

    let descriptionEl = null;
    for (const sel of descSelectors) {
      descriptionEl = document.querySelector(sel);
      if (descriptionEl && descriptionEl.innerText.trim().length > 50) break;
      descriptionEl = null;
    }

    if (descriptionEl) {
      job["About The Role"] = descriptionEl.innerText.trim();
      const bullets = descriptionEl.querySelectorAll("li");
      if (bullets.length > 0) {
        job["Key Responsibilities"] = Array.from(bullets)
          .map(li => li.innerText.trim())
          .filter(t => t.length > 10);
      }
    }

    return job;
  }

  // ─── Message Listener ──────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.action === "scrapeProfile") {
      (async () => {
        try {
          // Scroll page slowly to trigger LinkedIn's lazy-loading AJAX
          await autoScroll();
          const data = scrapeProfile();
          // Scroll back to top AFTER scraping so user's view is restored
          window.scrollTo(0, 0);
          sendResponse({ success: true, data, pageType: "profile" });
        } catch (err) {
          sendResponse({ success: false, error: err.message, stack: err.stack });
        }
      })();
      return true; // Keep message channel open for async response
    } else if (request.action === "scrapeJob") {
      try {
        const data = scrapeJobDescription();
        sendResponse({ success: true, data, pageType: "job" });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    } else if (request.action === "getPageType") {
      sendResponse({ pageType: getPageType() });
    } else if (request.action === "debugDom") {
      try {
        const debug = {
          url: window.location.href,
          pageType: getPageType(),
          pageTitle: document.title,
          h1Text: document.querySelector("h1")?.innerText?.trim() || "",
          sectionCount: document.querySelectorAll("section").length,
          sectionHeaders: [],
          sectionSizes: [],
        };

        document.querySelectorAll("section").forEach((section, idx) => {
          // Only check direct-descendant h2s to avoid matching nested section headers
          const h2 = section.querySelector(":scope > div h2, h2");
          const headerText = h2?.innerText?.trim() || "";
          const size = section.innerHTML.length;
          if (headerText) {
            debug.sectionHeaders.push(`[${idx}] "${headerText}" (${size} chars)`);
          }
        });

        sendResponse({ success: true, data: debug });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    } else if (request.action === "debugItems") {
      // Auto-scroll first, then dump raw item texts from each section
      (async () => {
        try {
          await autoScroll();
          const sectionNames = ["experience", "education", "skills", "licenses", "projects"];
          const result = {};
          for (const name of sectionNames) {
            const sec = findSection([name]);
            if (sec) {
              const items = getSectionItems(sec);
              result[name] = {
                itemCount: items.length,
                items: items.slice(0, 5).map((item, i) => ({
                  index: i,
                  texts: getItemTexts(item),
                  html: item.innerHTML.substring(0, 600),
                })),
              };
            } else {
              result[name] = { itemCount: 0, items: [], note: "section not found" };
            }
          }
          window.scrollTo(0, 0);
          sendResponse({ success: true, data: result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }
    return true;
  });
})();
