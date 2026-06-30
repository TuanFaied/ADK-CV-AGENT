/**
 * Content Script - LinkedIn Profile & Job Description Scraper
 * Injected into LinkedIn pages to extract structured profile and job data.
 *
 * Strategy: Multi-layer extraction approach for resilience against DOM changes.
 *   1. Try JSON-LD / embedded structured data first (most stable)
 *   2. Fall back to multiple DOM selector patterns (broad + specific)
 *   3. Use text-based heuristics as last resort
 *
 * Communicates with popup.js via chrome.runtime.onMessage.
 */

(() => {
  "use strict";

  // ─── Utility Helpers ────────────────────────────────────────────────

  /** Safely get trimmed text from first matching CSS selector. */
  function getText(selectors, root = document, fallback = "") {
    // Accept array of selectors to try in order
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

  // ─── JSON-LD Extraction (Most Stable) ───────────────────────────────

  function extractJsonLd() {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const script of scripts) {
      try {
        const data = JSON.parse(script.textContent);
        if (data["@type"] === "Person" || data["@type"] === "ProfilePage") {
          return data;
        }
        if (data.mainEntity && data.mainEntity["@type"] === "Person") {
          return data.mainEntity;
        }
      } catch (_) { /* skip invalid JSON */ }
    }
    return null;
  }

  // ─── Profile Section Finder (Resilient) ─────────────────────────────

  /**
   * Find a LinkedIn profile section by multiple strategies:
   * 1. By element ID (e.g. #experience, #education)
   * 2. By section header text content
   * 3. By data attributes
   */
  function findSection(sectionId, headerTexts = []) {
    // Strategy 1: Direct ID lookup
    const byId = document.getElementById(sectionId);
    if (byId) {
      const section = byId.closest("section") || byId.parentElement?.closest("section");
      if (section) return section;
    }

    // Strategy 2: Search by header text
    const normalizedTexts = headerTexts.map(t => t.toLowerCase());
    const allSections = document.querySelectorAll("section");
    for (const section of allSections) {
      // Check visually-hidden headers
      const headers = section.querySelectorAll(
        ".pvs-header__title .visually-hidden, .pv-profile-section__title, h2, [class*='header'] span"
      );
      for (const h of headers) {
        const text = h.innerText?.trim().toLowerCase();
        if (text && normalizedTexts.some(t => text.includes(t))) {
          return section;
        }
      }
    }

    // Strategy 3: Check aria-labels and data attributes
    for (const section of allSections) {
      const label = (section.getAttribute("aria-label") || "").toLowerCase();
      if (normalizedTexts.some(t => label.includes(t))) {
        return section;
      }
    }

    return null;
  }

  /**
   * Get list items from a section. Tries multiple item selector patterns.
   */
  function getSectionItems(section) {
    if (!section) return [];
    const selectors = [
      "li.artdeco-list__item",
      "li.pvs-list__paged-list-item",
      "li[class*='pvs-list__item']",
      "li[class*='artdeco-list']",
      ".pvs-entity",
      "ul > li",
    ];
    for (const sel of selectors) {
      const items = section.querySelectorAll(sel);
      if (items.length > 0) return Array.from(items);
    }
    return [];
  }

  /**
   * Extract visible text spans from a list item.
   * LinkedIn uses span[aria-hidden="true"] for the visible copy.
   */
  function getItemTexts(item) {
    // Strategy 1: aria-hidden spans (LinkedIn's standard pattern)
    let spans = item.querySelectorAll('span[aria-hidden="true"]');
    if (spans.length === 0) {
      // Strategy 2: Specific class patterns
      spans = item.querySelectorAll(
        ".t-bold span, .t-normal span, .display-flex span, .visually-hidden + span"
      );
    }
    if (spans.length === 0) {
      // Strategy 3: All direct text spans
      spans = item.querySelectorAll("span:not(.visually-hidden)");
    }

    const texts = [];
    const seen = new Set();
    for (const span of spans) {
      const text = span.innerText?.trim();
      // Filter out empty, duplicate, and "visually-hidden" class text
      if (text && text.length > 0 && !seen.has(text) && !span.classList.contains("visually-hidden")) {
        // Skip very short noise text like "·" or single chars
        if (text.length > 1 || /[A-Za-z0-9]/.test(text)) {
          seen.add(text);
          texts.push(text);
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
      _debug: { method: "dom", sectionsFound: [] },
    };

    // ─── Try JSON-LD first ───────────────────────────────────────
    const jsonLd = extractJsonLd();
    if (jsonLd) {
      profile._debug.method = "json-ld+dom";
      if (jsonLd.name) profile.name = jsonLd.name;
      if (jsonLd.jobTitle) profile.headline = jsonLd.jobTitle;
      if (jsonLd.address) {
        profile.address = typeof jsonLd.address === "string"
          ? jsonLd.address
          : jsonLd.address.addressLocality || "";
      }
    }

    // ─── Name (DOM fallbacks) ────────────────────────────────────
    if (!profile.name) {
      profile.name = getText([
        "h1.text-heading-xlarge",
        ".text-heading-xlarge",
        "h1.top-card-layout__title",
        ".pv-top-card--list .text-heading-xlarge",
        "[data-anonymize='person-name']",
        "h1",
      ]);
    }

    // ─── Headline ────────────────────────────────────────────────
    if (!profile.headline) {
      profile.headline = getText([
        ".text-body-medium.break-words",
        ".top-card-layout__headline",
        ".pv-top-card--list .text-body-medium",
        "[data-anonymize='headline']",
      ]);
    }

    // ─── Location / Address ──────────────────────────────────────
    if (!profile.address) {
      profile.address = getText([
        ".text-body-small.inline.t-black--light.break-words",
        ".pv-top-card--list .text-body-small.inline",
        ".top-card__subline-item",
        "[data-anonymize='location']",
        "span.t-black--light.break-words",
      ]);
    }

    // ─── About / Summary ─────────────────────────────────────────
    profile.summary = scrapeAbout();

    // ─── Experience ──────────────────────────────────────────────
    const expSection = findSection("experience", ["experience"]);
    if (expSection) {
      profile._debug.sectionsFound.push("experience");
      profile.experience = scrapeExperience(expSection);
    }

    // ─── Education ───────────────────────────────────────────────
    const eduSection = findSection("education", ["education"]);
    if (eduSection) {
      profile._debug.sectionsFound.push("education");
      profile.education = scrapeEducation(eduSection);
    }

    // ─── Skills ──────────────────────────────────────────────────
    const skillsSection = findSection("skills", ["skills"]);
    if (skillsSection) {
      profile._debug.sectionsFound.push("skills");
      profile.technicalSkills = scrapeSkills(skillsSection);
    }

    // ─── Certifications ──────────────────────────────────────────
    const certSection = findSection("licenses_and_certifications", ["licenses", "certifications"]);
    if (certSection) {
      profile._debug.sectionsFound.push("certifications");
      profile.certifications = scrapeGenericList(certSection, ["title", "organization", "date"]);
    }

    // ─── Volunteer ───────────────────────────────────────────────
    const volSection = findSection("volunteering_experience", ["volunteer"]);
    if (volSection) {
      profile._debug.sectionsFound.push("volunteer");
      profile.volunteer = scrapeGenericList(volSection, ["title", "organization", "duration", "description"]);
    }

    // ─── Languages ───────────────────────────────────────────────
    const langSection = findSection("languages", ["languages"]);
    if (langSection) {
      profile._debug.sectionsFound.push("languages");
      const items = getSectionItems(langSection);
      profile.languages = items.map(item => {
        const texts = getItemTexts(item);
        return { language: texts[0] || "", proficiency: texts[1] || "" };
      }).filter(l => l.language);
    }

    // ─── Projects ────────────────────────────────────────────────
    const projSection = findSection("projects", ["projects"]);
    if (projSection) {
      profile._debug.sectionsFound.push("projects");
      profile.projects = scrapeGenericList(projSection, ["title", "description", "duration"]);
    }

    // ─── Honors & Awards ─────────────────────────────────────────
    const awardsSection = findSection("honors_and_awards", ["honors", "awards"]);
    if (awardsSection) {
      profile._debug.sectionsFound.push("honors_awards");
      profile.honors_awards = scrapeGenericList(awardsSection, ["title", "organization", "date"]);
    }

    return profile;
  }

  // ─── Section-Specific Scrapers ─────────────────────────────────────

  function scrapeAbout() {
    // Strategy 1: Find section by ID
    const aboutSection = findSection("about", ["about"]);
    if (aboutSection) {
      // Look for the main text content
      const contentSelectors = [
        ".inline-show-more-text",
        ".display-flex.full-width span[aria-hidden='true']",
        ".pv-shared-text-with-see-more span[aria-hidden='true']",
        ".pvs-list__outer-container span[aria-hidden='true']",
        ".full-width span:not(.visually-hidden)",
      ];
      for (const sel of contentSelectors) {
        const el = aboutSection.querySelector(sel);
        if (el && el.innerText.trim().length > 20) {
          return el.innerText.trim();
        }
      }
      // Last resort: get all text from the section that isn't the header
      const allText = aboutSection.innerText.trim();
      const lines = allText.split("\n").filter(l => l.trim().length > 0);
      // Skip the first line (it's usually the section header "About")
      if (lines.length > 1) {
        return lines.slice(1).join("\n").trim();
      }
    }
    return "";
  }

  function scrapeExperience(section) {
    const items = getSectionItems(section);
    const results = [];

    for (const item of items) {
      const texts = getItemTexts(item);
      if (texts.length === 0) continue;

      // LinkedIn experience can be structured in different ways:
      // Pattern A (single role): [Title, Company, Duration, Location, Description...]
      // Pattern B (multi-role at company): [Company, then nested roles]

      // Check if this item has nested sub-items (multi-role at same company)
      const nestedItems = item.querySelectorAll("li.pvs-list__paged-list-item, li[class*='pvs-list__item']");
      if (nestedItems.length > 1) {
        // Multi-role: first text is company name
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
        // Single role
        results.push({
          title: texts[0] || "",
          company: texts[1] || "",
          duration: findDuration(texts) || "",
          description: extractDescription(texts) || "",
        });
      }
    }
    return results.filter(e => e.title);
  }

  function scrapeEducation(section) {
    const items = getSectionItems(section);
    return items.map(item => {
      const texts = getItemTexts(item);
      return {
        institution: texts[0] || "",
        degree: texts[1] || texts[0] || "",
        duration: findDuration(texts) || "",
      };
    }).filter(e => e.institution);
  }

  function scrapeSkills(section) {
    const items = getSectionItems(section);
    const skills = [];
    const seen = new Set();

    for (const item of items) {
      const texts = getItemTexts(item);
      // The first text in each skill item is usually the skill name
      if (texts[0] && texts[0].length < 80 && !texts[0].match(/^\d/)) {
        const skill = texts[0].trim();
        if (!seen.has(skill.toLowerCase())) {
          seen.add(skill.toLowerCase());
          skills.push(skill);
        }
      }
    }

    // If section-based extraction failed, try a broader approach
    if (skills.length === 0) {
      const allSpans = section.querySelectorAll('span[aria-hidden="true"]');
      for (const span of allSpans) {
        const text = span.innerText?.trim();
        if (text && text.length > 1 && text.length < 60 && !text.match(/^\d/) && !text.includes("endorsement")) {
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
        obj[field] = texts[i] || "";
      });
      return obj;
    }).filter(item => {
      // Keep items that have at least one non-empty field
      return Object.values(item).some(v => v && v.length > 0);
    });
  }

  // ─── Text Analysis Helpers ─────────────────────────────────────────

  /** Find a duration string (contains dates like "Jan 2020 - Present") in text array. */
  function findDuration(texts) {
    const datePattern = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|\d{4})\b/i;
    const durationPattern = /\d{4}\s*[-–—]\s*(present|\d{4}|current)/i;
    const monthYearPattern = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{4}/i;

    for (const text of texts) {
      if (durationPattern.test(text) || (monthYearPattern.test(text) && text.includes("-"))) {
        return text;
      }
    }
    // Also check for standalone duration like "1 yr 3 mos" or "2 years"
    for (const text of texts) {
      if (/\d+\s*(yr|year|mo|month|week)/i.test(text)) {
        return text;
      }
    }
    return "";
  }

  /** Extract description text (longer entries that aren't titles/durations). */
  function extractDescription(texts) {
    const descriptions = texts.filter(t => {
      // Skip short entries (likely titles, companies, durations)
      if (t.length < 30) return false;
      // Skip date-like entries
      if (/^\d{4}\s*[-–]/.test(t)) return false;
      if (/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(t)) return false;
      return true;
    });
    return descriptions.join(". ");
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

    // Job title — try multiple selectors
    job.Position = getText([
      ".job-details-jobs-unified-top-card__job-title h1",
      ".job-details-jobs-unified-top-card__job-title a",
      ".t-24.job-details-jobs-unified-top-card__job-title",
      ".jobs-unified-top-card__job-title",
      ".top-card-layout__title",
      "h1.t-24",
      "h1",
    ]);

    // Company name
    job.Company = getText([
      ".job-details-jobs-unified-top-card__company-name a",
      ".job-details-jobs-unified-top-card__company-name",
      ".jobs-unified-top-card__company-name a",
      ".topcard__org-name-link",
      "[data-anonymize='company-name']",
    ]);

    // Location
    job.Location = getText([
      ".job-details-jobs-unified-top-card__bullet",
      ".jobs-unified-top-card__bullet",
      ".topcard__flavor--bullet",
      ".job-details-jobs-unified-top-card__primary-description-container .tvm__text",
    ]);

    // Full job description text
    const descSelectors = [
      ".jobs-description__content .jobs-box__html-content",
      ".jobs-description-content__text",
      ".jobs-description__content",
      "#job-details",
      ".description__text",
      "[class*='jobs-description']",
    ];

    let descriptionEl = null;
    for (const sel of descSelectors) {
      descriptionEl = document.querySelector(sel);
      if (descriptionEl && descriptionEl.innerText.trim().length > 50) break;
      descriptionEl = null;
    }

    if (descriptionEl) {
      const fullText = descriptionEl.innerText.trim();
      job["About The Role"] = fullText;

      // Try to extract bullet points as Key Responsibilities
      const bullets = descriptionEl.querySelectorAll("li");
      if (bullets.length > 0) {
        job["Key Responsibilities"] = Array.from(bullets)
          .map((li) => li.innerText.trim())
          .filter((t) => t.length > 10);
      }
    }

    return job;
  }

  // ─── Message Listener ──────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.action === "scrapeProfile") {
      try {
        const data = scrapeProfile();
        sendResponse({ success: true, data, pageType: "profile" });
      } catch (err) {
        sendResponse({ success: false, error: err.message, stack: err.stack });
      }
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
      // Debug helper: return info about what sections are found
      try {
        const debug = {
          url: window.location.href,
          pageType: getPageType(),
          hasJsonLd: !!extractJsonLd(),
          sectionIds: [],
          sectionHeaders: [],
          h1Text: document.querySelector("h1")?.innerText?.trim() || "",
        };

        document.querySelectorAll("section").forEach(section => {
          const id = section.querySelector("[id]");
          if (id) debug.sectionIds.push(id.id);
          const header = section.querySelector("h2, .pvs-header__title .visually-hidden");
          if (header) debug.sectionHeaders.push(header.innerText?.trim());
        });

        sendResponse({ success: true, data: debug });
      } catch (err) {
        sendResponse({ success: false, error: err.message });
      }
    }
    return true; // Keep message channel open for async response
  });
})();
