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
   * Scroll the page using scrollIntoView() on each section/heading.
   * This works regardless of which container LinkedIn uses as the scroll parent,
   * and correctly fires Intersection Observers that trigger lazy-loading.
   */
  async function autoScroll() {
    // If we're inside a details modal/page, we often need to scroll the window itself,
    // or a specific scroller div (like the main window) down.
    const scrollStep = 800;
    const scrollDelay = 400; // Give React time to fetch data
    let currentScroll = 0;
    let maxScrollAttempts = 75; // ~30 seconds max scroll (75 * 400ms = 30s)

    for (let i = 0; i < maxScrollAttempts; i++) {
      window.scrollTo(0, currentScroll);
      currentScroll += scrollStep;
      
      // Also scroll any modal/dialog boxes if they exist
      const modals = document.querySelectorAll('.artdeco-modal__content, .scaffold-layout__main, .scaffold-layout__list, [data-component-type="LazyColumn"], main');
      for (const m of modals) {
        m.scrollTop += scrollStep;
      }
      
      await new Promise((r) => setTimeout(r, scrollDelay));
      
      // Check if we've hit the bottom of the body
      if (document.body.scrollHeight <= currentScroll) {
        // Wait a bit to see if new content loads
        await new Promise((r) => setTimeout(r, 1500));
        if (document.body.scrollHeight <= currentScroll) break; // really at bottom
      }
    }

    // Scroll back to the top before collecting data to ensure DOM is correctly positioned
    window.scrollTo(0, 0);
    const modalsToTop = document.querySelectorAll('.artdeco-modal__content, .scaffold-layout__main, .scaffold-layout__list, [data-component-type="LazyColumn"], main');
    for (const m of modalsToTop) {
      m.scrollTop = 0;
    }
    await new Promise((r) => setTimeout(r, 1000));

    // Secondary strategy: Collect all elements that act as scroll anchors
    const anchors = Array.from(new Set([
      ...document.querySelectorAll("section"),
      ...document.querySelectorAll("h2"),
      ...document.querySelectorAll("main"),
      ...document.querySelectorAll("[data-view-name]"),
      ...document.querySelectorAll(".artdeco-card"),
      ...document.querySelectorAll("[class*='pv-profile-section']"),
      ...document.querySelectorAll('div[componentkey^="entity-collection-item"]'),
      ...document.querySelectorAll('li.artdeco-list__item')
    ]));

    // Sort top-to-bottom by their current document position
    anchors.sort((a, b) => {
      const aRect = a.getBoundingClientRect();
      const bRect = b.getBoundingClientRect();
      return (aRect.top + window.scrollY) - (bRect.top + window.scrollY);
    });

    // ScrollIntoView on each anchor — browser figures out the right container
    for (const el of anchors) {
      try {
        el.scrollIntoView({ behavior: "instant", block: "start" });
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 100)); // fast scroll
    }

    // Return to the top one final time
    window.scrollTo(0, 0);
    for (const m of modalsToTop) { m.scrollTop = 0; }
    
    // Extra wait for AJAX responses and React renders
    await new Promise((r) => setTimeout(r, 1500));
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
   * LinkedIn uses TWO different structures:
   *   1. ul > li  (Experience)
   *   2. div[componentkey^="entity-collection-item"]  (Education, Skills, Certs, Projects)
   */
  function getSectionItems(section) {
    if (!section) return [];

    // Strategy 1: ul > li — pick the ul with the most direct li children
    let bestUl = null;
    let bestCount = 0;
    for (const ul of section.querySelectorAll("ul")) {
      const liCount = Array.from(ul.children).filter(el => el.tagName === "LI").length;
      if (liCount > bestCount && liCount <= 200) {
        bestCount = liCount;
        bestUl = ul;
      }
    }
    if (bestUl && bestCount > 0) {
      return Array.from(bestUl.children).filter(el => el.tagName === "LI");
    }

    // Strategy 2: div[componentkey^="entity-collection-item"] — LinkedIn's new div-based layout
    // (Education, Licenses, Projects, Skills all use this in 2024+)
    const entityItems = section.querySelectorAll('div[componentkey^="entity-collection-item"]');
    if (entityItems.length > 0) return Array.from(entityItems);

    // Strategy 3: LazyColumn direct div children
    const lazyCol = section.querySelector('[data-component-type="LazyColumn"]');
    if (lazyCol) {
      const divChildren = Array.from(lazyCol.children).filter(el => el.tagName === "DIV");
      if (divChildren.length > 0) return divChildren;
    }

    // Strategy 4: class-based fallback
    for (const sel of [
      "li.artdeco-list__item",
      "li.pvs-list__paged-list-item",
      "li[class*='pvs-list__item']",
    ]) {
      try {
        const items = section.querySelectorAll(sel);
        if (items.length > 0) return Array.from(items);
      } catch (_) {}
    }

    return [];
  }

  /**
   * Extract visible text lines from a list item.
   * LinkedIn uses span[aria-hidden="true"] for li-based sections (Experience)
   * and direct <p> text for div-based sections (Education, Skills, Certs).
   */
  function getItemTexts(item) {
    const texts = [];
    const seen = new Set();

    function add(text) {
      const t = (text || "").trim();
      if (!t || seen.has(t)) return;
      if (t.length === 1 && !/[A-Za-z0-9]/.test(t)) return;
      if (/^(see more|show all|see less|see all|show less|add|edit)$/i.test(t)) return;
      seen.add(t);
      texts.push(t);
    }

    // Primary: span[aria-hidden="true"] — works for li-based sections (Experience)
    for (const span of item.querySelectorAll('span[aria-hidden="true"]')) {
      add(span.innerText);
    }

    // Secondary: <p> element text — works for div-based sections (Education, Certs, Projects)
    if (texts.length === 0) {
      for (const p of item.querySelectorAll("p")) {
        add(p.innerText);
      }
    }

    // Tertiary: full innerText split by newlines
    if (texts.length === 0) {
      for (const line of (item.innerText || "").split("\n")) {
        add(line);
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

      // Check for multi-role (multiple positions at one company)
      const nestedUls = item.querySelectorAll("ul");
      let nestedItems = [];
      for (const nul of nestedUls) {
        const nlis = Array.from(nul.children).filter(el => el.tagName === "LI");
        if (nlis.length > 1) { nestedItems = nlis; break; }
      }

      if (nestedItems.length > 1) {
        // Multi-role: texts[0] is the company name
        const company = texts[0] || "";
        for (const nested of nestedItems) {
          const nt = getItemTexts(nested);
          if (nt.length > 0) {
            const dur = findDuration(nt);
            results.push({
              title: nt[0] || "",
              company,
              duration: dur || "",
              description: extractDescription(nt) || "",
            });
          }
        }
      } else {
        // Single role:
        // LinkedIn order: [title, duration, company?, employmentType?, skills?]
        const title = texts[0] || "";
        const duration = findDuration(texts);
        // Company = first text that is not title, not the duration string,
        // not an employment type label, and not a "X skills" summary
        const company = texts.find(t =>
          t !== title &&
          t !== duration &&
          t.length >= 2 &&
          t.length < 120 &&
          !/\bskill/i.test(t) &&
          !/^\d+ endorsement/i.test(t) &&
          !/^(Full.time|Part.time|Self.employed|Freelance|Contract|Internship|Apprenticeship)$/i.test(t)
        ) || "";

        results.push({
          title,
          company,
          duration: duration || "",
          description: extractDescription(
            texts.filter(t => t !== title && t !== company && t !== duration)
          ) || "",
        });
      }
    }
    return results.filter(e => e.title);
  }

  function scrapeEducation(section) {
    const items = getSectionItems(section);
    return items.map(item => {
      const texts = getItemTexts(item);
      const institution = texts[0] || "";
      const duration = findDuration(texts);
      // Degree = first text that is not the institution and not the duration
      const degree = texts.find(t =>
        t !== institution && t !== duration && t.length > 0
      ) || "";
      return { institution, degree, duration: duration || "" };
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
          try { document.body.firstElementChild?.scrollIntoView({ behavior: "instant", block: "start" }); } catch (_) {}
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
              // Count ALL uls and their li children for diagnosis
              const ulStats = Array.from(sec.querySelectorAll("ul")).map(ul => ({
                liCount: Array.from(ul.children).filter(el => el.tagName === "LI").length,
                firstLiHtml: ul.children[0]?.tagName,
              }));
              result[name] = {
                itemCount: items.length,
                ulStats,
                sectionHtml: sec.innerHTML.substring(0, 500),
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
          try { document.body.firstElementChild?.scrollIntoView({ behavior: "instant", block: "start" }); } catch (_) {}
          sendResponse({ success: true, data: result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    } else if (request.action === "scrapeDetailSection") {
      // Scrape a specific section type on a LinkedIn /details/ page (skills, certs, projects)
      (async () => {
        try {
          // Wait for React to finish rendering the detail page
          await new Promise(r => setTimeout(r, 2000));
          await autoScroll();

          const sectionType = request.sectionType; // "skills"|"certifications"|"projects"
          let data = [];

          // Detail pages render ALL items as div[componentkey^="entity-collection-item"]
          const allItems = Array.from(
            document.querySelectorAll('div[componentkey^="entity-collection-item"]')
          );

          if (sectionType === "skills") {
            const seen = new Set();
            for (const item of allItems) {
              const texts = getItemTexts(item);
              const skill = texts.find(t =>
                t.length > 1 && t.length < 80 && !/^\d+ endorsement/i.test(t)
              );
              if (skill && !seen.has(skill.toLowerCase())) {
                seen.add(skill.toLowerCase());
                data.push(skill);
              }
            }
          } else if (sectionType === "certifications") {
            for (const item of allItems) {
              const texts = getItemTexts(item);
              if (!texts[0]) continue;
              const duration = findDuration(texts);
              data.push({
                title: texts[0],
                organization: texts.find(t => t !== texts[0] && t !== duration && t.length < 120) || "",
                date: duration || "",
              });
            }
            data = data.filter(c => c.title);
          } else if (sectionType === "projects") {
            for (const item of allItems) {
              const texts = getItemTexts(item);
              if (!texts[0]) continue;
              const duration = findDuration(texts);
              data.push({
                title: texts[0],
                duration: duration || "",
                description: extractDescription(texts.filter(t => t !== texts[0] && t !== duration)) || "",
              });
            }
            data = data.filter(p => p.title);
          } else if (sectionType === "contact-info") {
            // Contact info overlay uses generic headers and text
            const sections = document.querySelectorAll("div[componentkey]");
            const contactInfo = {};
            
            // Loop through the contact info blocks
            for (const section of sections) {
              const texts = getItemTexts(section);
              if (!texts || texts.length === 0) continue;
              
              // Each block usually has a title like "Phone", "Email", "Birthday", "Your profile"
              if (texts.includes("Phone")) {
                const phoneText = texts.find(t => t.match(/[\d\-\+\(\)\s]{7,}/));
                if (phoneText) contactInfo.phone = phoneText.trim();
              } else if (texts.includes("Email")) {
                const emailText = texts.find(t => t.includes("@"));
                if (emailText) contactInfo.email = emailText.trim();
              } else if (texts.includes("Birthday")) {
                const bdayIdx = texts.indexOf("Birthday");
                if (bdayIdx !== -1 && texts[bdayIdx + 1]) {
                  contactInfo.birthday = texts[bdayIdx + 1].trim();
                }
              } else if (texts.includes("Your profile")) {
                const profileUrl = texts.find(t => t.includes("linkedin.com/in/"));
                if (profileUrl) contactInfo.linkedIn = profileUrl.trim();
              }
            }
            
            // Fallback for getting email from mailto links just in case
            const mailto = document.querySelector('a[href^="mailto:"]');
            if (mailto && !contactInfo.email) {
              contactInfo.email = mailto.href.replace("mailto:", "");
            }
            
            data = contactInfo;
          }

          sendResponse({ success: true, data });
        } catch (err) {
          sendResponse({ success: false, error: err.message, data: [] });
        }
      })();
      return true;
    }
    return true;
  });
})();
