/**
 * Content Script - LinkedIn Profile & Job Description Scraper
 * Injected into LinkedIn pages to extract structured profile and job data.
 *
 * Communicates with popup.js via chrome.runtime.onMessage.
 */

(() => {
  "use strict";

  // ─── Utility Helpers ────────────────────────────────────────────────

  /** Safely get trimmed text from a CSS selector, or return fallback. */
  function getText(selector, root = document, fallback = "") {
    const el = root.querySelector(selector);
    return el ? el.innerText.trim() : fallback;
  }

  /** Get all matching elements and return their trimmed text. */
  function getAllText(selector, root = document) {
    return Array.from(root.querySelectorAll(selector))
      .map((el) => el.innerText.trim())
      .filter(Boolean);
  }

  /** Detect page type based on URL. */
  function getPageType() {
    const url = window.location.href;
    if (url.includes("/jobs/view/") || url.includes("/jobs/collections/")) {
      return "job";
    }
    if (url.includes("/in/")) {
      return "profile";
    }
    return "unknown";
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
    };

    // --- Name ---
    profile.name =
      getText(".text-heading-xlarge") ||
      getText("h1.top-card-layout__title") ||
      getText("h1");

    // --- Headline ---
    profile.headline =
      getText(".text-body-medium.break-words") ||
      getText(".top-card-layout__headline");

    // --- Location / Address ---
    profile.address =
      getText(".text-body-small.inline.t-black--light.break-words") ||
      getText(".top-card__subline-item");

    // --- About / Summary ---
    const aboutSection = document.querySelector(
      "#about ~ div .inline-show-more-text, #about + div + div .inline-show-more-text"
    );
    if (aboutSection) {
      profile.summary = aboutSection.innerText.trim();
    } else {
      // Fallback: search for the about section by text
      const sections = document.querySelectorAll("section");
      for (const section of sections) {
        const header = section.querySelector(
          "#about, .pvs-header__title .visually-hidden"
        );
        if (
          header &&
          (header.id === "about" ||
            header.innerText.toLowerCase().includes("about"))
        ) {
          const contentEl = section.querySelector(
            ".display-flex.full-width span[aria-hidden='true'], .inline-show-more-text"
          );
          if (contentEl) {
            profile.summary = contentEl.innerText.trim();
          }
          break;
        }
      }
    }

    // --- Experience ---
    profile.experience = scrapeListSection("experience", (item) => {
      const lines = item.querySelectorAll(
        ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
      );
      const texts = Array.from(lines).map((l) => l.innerText.trim());
      return {
        title: texts[0] || "",
        company: texts[1] || "",
        duration: texts[2] || "",
        description: texts.slice(3).join(". ") || "",
      };
    });

    // --- Education ---
    profile.education = scrapeListSection("education", (item) => {
      const lines = item.querySelectorAll(
        ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
      );
      const texts = Array.from(lines).map((l) => l.innerText.trim());
      return {
        degree: texts[1] || texts[0] || "",
        institution: texts[0] || "",
        duration: texts[2] || "",
      };
    });

    // --- Skills ---
    profile.technicalSkills = scrapeSkills();

    // --- Certifications ---
    profile.certifications = scrapeListSection(
      "licenses_and_certifications",
      (item) => {
        const lines = item.querySelectorAll(
          ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
        );
        const texts = Array.from(lines).map((l) => l.innerText.trim());
        return {
          title: texts[0] || "",
          organization: texts[1] || "",
          date: texts[2] || "",
        };
      }
    );

    // --- Volunteer ---
    profile.volunteer = scrapeListSection("volunteering_experience", (item) => {
      const lines = item.querySelectorAll(
        ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
      );
      const texts = Array.from(lines).map((l) => l.innerText.trim());
      return {
        title: texts[0] || "",
        organization: texts[1] || "",
        duration: texts[2] || "",
        description: texts.slice(3).join(". ") || "",
      };
    });

    // --- Languages ---
    profile.languages = scrapeListSection("languages", (item) => {
      const lines = item.querySelectorAll(
        ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
      );
      const texts = Array.from(lines).map((l) => l.innerText.trim());
      return {
        language: texts[0] || "",
        proficiency: texts[1] || "",
      };
    });

    // --- Honors & Awards ---
    profile.honors_awards = scrapeListSection("honors_and_awards", (item) => {
      const lines = item.querySelectorAll(
        ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
      );
      const texts = Array.from(lines).map((l) => l.innerText.trim());
      return {
        title: texts[0] || "",
        organization: texts[1] || "",
        date: texts[2] || "",
      };
    });

    // --- Projects ---
    profile.projects = scrapeListSection("projects", (item) => {
      const lines = item.querySelectorAll(
        ".display-flex.align-items-center span[aria-hidden='true'], .t-bold span[aria-hidden='true'], .t-normal span[aria-hidden='true']"
      );
      const texts = Array.from(lines).map((l) => l.innerText.trim());
      return {
        title: texts[0] || "",
        description: texts.slice(1).join(". ") || "",
        duration: "",
      };
    });

    return profile;
  }

  /**
   * Generic section scraper.
   * Finds a LinkedIn section by its ID anchor and iterates its list items.
   */
  function scrapeListSection(sectionId, extractFn) {
    const results = [];
    const anchor = document.getElementById(sectionId);
    if (!anchor) return results;

    // Walk up to the parent <section>
    let section = anchor.closest("section");
    if (!section) {
      section = anchor.parentElement?.closest("section");
    }
    if (!section) return results;

    const items = section.querySelectorAll(
      "li.artdeco-list__item, li.pvs-list__paged-list-item"
    );
    for (const item of items) {
      try {
        const data = extractFn(item);
        if (data && (data.title || data.degree || data.language || data.name)) {
          results.push(data);
        }
      } catch (_) {
        /* skip malformed items */
      }
    }
    return results;
  }

  /** Scrape skills from the Skills section. */
  function scrapeSkills() {
    const skills = [];
    const anchor = document.getElementById("skills");
    if (!anchor) return skills;

    let section = anchor.closest("section");
    if (!section) section = anchor.parentElement?.closest("section");
    if (!section) return skills;

    const items = section.querySelectorAll(
      "li.artdeco-list__item span[aria-hidden='true'], li.pvs-list__paged-list-item span[aria-hidden='true']"
    );
    for (const item of items) {
      const text = item.innerText.trim();
      if (text && !text.match(/^\d/) && text.length < 60) {
        skills.push(text);
      }
    }
    // Deduplicate
    return [...new Set(skills)];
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

    // Job title
    job.Position =
      getText(".job-details-jobs-unified-top-card__job-title h1") ||
      getText(".t-24.job-details-jobs-unified-top-card__job-title") ||
      getText(".top-card-layout__title") ||
      getText("h1");

    // Company name
    job.Company =
      getText(
        ".job-details-jobs-unified-top-card__company-name a"
      ) ||
      getText(
        ".job-details-jobs-unified-top-card__company-name"
      ) ||
      getText(".topcard__org-name-link");

    // Location
    job.Location =
      getText(
        ".job-details-jobs-unified-top-card__bullet"
      ) ||
      getText(".topcard__flavor--bullet");

    // Full job description text
    const descriptionEl = document.querySelector(
      ".jobs-description__content .jobs-box__html-content, " +
      ".jobs-description-content__text, " +
      ".description__text, " +
      "#job-details"
    );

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
        sendResponse({ success: false, error: err.message });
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
    }
    return true; // Keep message channel open for async response
  });
})();
