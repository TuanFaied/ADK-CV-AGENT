/**
 * Popup Logic – Orchestrates profile scraping, job capture,
 * and CV generation via the FastAPI backend.
 */
(() => {
  "use strict";

  // ─── Configuration ──────────────────────────────────────────────
  const API_BASE = "http://127.0.0.1:8000";

  // ─── DOM References ─────────────────────────────────────────────
  const $ = (sel) => document.querySelector(sel);

  const els = {
    pageBadge: $("#pageBadge"),
    statusBanner: $("#statusBanner"),
    statusIcon: $("#statusIcon"),
    statusText: $("#statusText"),
    jobDescription: $("#jobDescription"),
    templateSelect: $("#templateSelect"),
    btnGenerate: $("#btnGenerate"),
    btnScrapeProfile: $("#btnScrapeProfile"),
    btnCaptureJob: $("#btnCaptureJob"),
    progressContainer: $("#progressContainer"),
    progressFill: $("#progressFill"),
    progressLabel: $("#progressLabel"),
    downloadArea: $("#downloadArea"),
    btnDownloadPdf: $("#btnDownloadPdf"),
    btnCopyLatex: $("#btnCopyLatex"),
    // Profile tab
    profileSummary: $("#profileSummary"),
    profileFields: $("#profileFields"),
    profileName: $("#profileName"),
    profileEmail: $("#profileEmail"),
    profilePhone: $("#profilePhone"),
    profileAddress: $("#profileAddress"),
    profileLinkedIn: $("#profileLinkedIn"),
    profileGithub: $("#profileGithub"),
    profileSummaryText: $("#profileSummaryText"),
    previewExperience: $("#previewExperience"),
    previewEducation: $("#previewEducation"),
    previewSkills: $("#previewSkills"),
    previewProjects: $("#previewProjects"),
    previewCerts: $("#previewCerts"),
    previewLangs: $("#previewLangs"),
    countExperience: $("#countExperience"),
    countEducation: $("#countEducation"),
    countSkills: $("#countSkills"),
    countProjects: $("#countProjects"),
    countCerts: $("#countCerts"),
    countLangs: $("#countLangs"),
    // Raw JSON tab
    rawJsonOutput: $("#rawJsonOutput"),
    btnCopyJson: $("#btnCopyJson"),
    btnDebugDom: $("#btnDebugDom"),
    btnDebugItems: $("#btnDebugItems"),
    btnClearStorage: $("#btnClearStorage"),
    debugOutput: $("#debugOutput"),
    debugText: $("#debugText"),
  };

  // ─── State ──────────────────────────────────────────────────────
  let profileData = null;
  let latexCode = null;
  let pdfBytes = null;

  // ─── Initialisation ────────────────────────────────────────────
  init();

  async function init() {
    setupTabs();
    loadStoredProfile();
    detectPageType();
    bindEvents();
  }

  // ─── Tab Switching ──────────────────────────────────────────────
  function setupTabs() {
    document.querySelectorAll(".tab").forEach((tab) => {
      tab.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
        document.querySelectorAll(".tab-content").forEach((tc) => tc.classList.remove("active"));
        tab.classList.add("active");
        $(`#tab-${tab.dataset.tab}`).classList.add("active");
      });
    });
  }

  // ─── Page Type Detection ────────────────────────────────────────
  function detectPageType() {
    getActiveTab((tab) => {
      if (!tab?.id) {
        setPageBadge("unknown");
        return;
      }
      chrome.tabs.sendMessage(tab.id, { action: "getPageType" }, (resp) => {
        if (chrome.runtime.lastError || !resp) {
          setPageBadge("unknown");
          return;
        }
        setPageBadge(resp.pageType);
      });
    });
  }

  function setPageBadge(type) {
    els.pageBadge.className = "header-badge";
    if (type === "profile") {
      els.pageBadge.textContent = "📄 Profile Page";
      els.pageBadge.classList.add("profile");
      els.btnScrapeProfile.disabled = false;
      setStatus("info", "ℹ️", "Ready to scrape your LinkedIn profile.");
    } else if (type === "job") {
      els.pageBadge.textContent = "💼 Job Page";
      els.pageBadge.classList.add("job");
      els.btnCaptureJob.disabled = false;
      setStatus("info", "ℹ️", "Job page detected – click Capture to extract.");
    } else {
      els.pageBadge.textContent = "🔗 Other Page";
      setStatus("info", "ℹ️", "Navigate to a LinkedIn profile or job page.");
    }
    updateGenerateButton();
  }

  // ─── Event Binding ──────────────────────────────────────────────
  function bindEvents() {
    els.btnScrapeProfile.addEventListener("click", handleScrapeProfile);
    els.btnCaptureJob.addEventListener("click", handleCaptureJob);
    els.btnGenerate.addEventListener("click", handleGenerate);
    els.btnDownloadPdf.addEventListener("click", handleDownloadPdf);
    els.btnCopyLatex.addEventListener("click", handleCopyLatex);
    els.jobDescription.addEventListener("input", updateGenerateButton);
    // Raw JSON tab
    els.btnCopyJson.addEventListener("click", handleCopyJson);
    els.btnDebugDom.addEventListener("click", handleDebugDom);
    els.btnDebugItems.addEventListener("click", handleDebugItems);
    els.btnClearStorage.addEventListener("click", handleClearStorage);
  }

  // ─── Profile Scraping ──────────────────────────────────────────
  function handleScrapeProfile() {
    els.btnScrapeProfile.disabled = true;
    setStatus("info", "⏳", "Scrolling page to load all sections (~20s)…");

    getActiveTab((tab) => {
      if (!tab?.id) {
        setStatus("error", "❌", "No active tab found.");
        els.btnScrapeProfile.disabled = false;
        return;
      }

      // Ensure content script is loaded then run the main scrape
      chrome.scripting.executeScript(
        { target: { tabId: tab.id }, files: ["content.js"] },
        () => {
          if (chrome.runtime.lastError) {
            setStatus("error", "❌", "Cannot inject script. Make sure you're on LinkedIn.");
            els.btnScrapeProfile.disabled = false;
            return;
          }
          chrome.tabs.sendMessage(tab.id, { action: "scrapeProfile" }, async (resp) => {
            if (chrome.runtime.lastError || !resp?.success) {
              setStatus("error", "❌", resp?.error || chrome.runtime.lastError?.message || "Scrape failed.");
              els.btnScrapeProfile.disabled = false;
              return;
            }

            const mainData = resp.data;

            // Extract username to build /details/ URLs
            const urlMatch = tab.url?.match(/\/in\/([^/?#]+)/);
            const username = urlMatch?.[1];

            if (username) {
              setStatus("info", "⏳", "Loading skills, certs, projects & contact info from detail pages…");
              // Run these sequentially because they now open ACTIVE tabs. 
              // If run concurrently, they steal focus from each other and become inactive,
              // which breaks the IntersectionObserver lazy-loading.
              const skills = await scrapeDetailPage(username, "skills");
              const certs = await scrapeDetailPage(username, "certifications");
              const projects = await scrapeDetailPage(username, "projects");
              const contactInfo = await scrapeDetailPage(username, "contact-info");
              
              if (skills.length > 0)   mainData.technicalSkills = skills;
              if (certs.length > 0)    mainData.certifications   = certs;
              if (projects.length > 0) mainData.projects         = projects;
              
              // Merge contact info
              if (contactInfo) {
                if (contactInfo.phone) mainData.phone = contactInfo.phone;
                if (contactInfo.email) mainData.email = contactInfo.email;
                if (contactInfo.birthday) mainData.birthday = contactInfo.birthday;
                // Don't overwrite the main profile LinkedIn URL unless it's missing
                if (contactInfo.linkedIn && !mainData.linkedIn) mainData.linkedIn = contactInfo.linkedIn;
              }
            }

            handleScrapeResponse({ success: true, data: mainData, pageType: "profile" });
          });
        }
      );
    });
  }

  /**
   * Open a LinkedIn /details/ page in a background tab.
   * Content script is already auto-injected via manifest on all linkedin.com pages.
   * We just wait for it to render then send the scrape message.
   */
  function scrapeDetailPage(username, sectionType) {
    let url;
    if (sectionType === "contact-info") {
      url = `https://www.linkedin.com/in/${username}/overlay/contact-info/`;
    } else {
      url = `https://www.linkedin.com/in/${username}/details/${sectionType}/`;
    }

    return new Promise((resolve) => {
      let resolved = false;
      const done = (data) => { if (!resolved) { resolved = true; resolve(data || []); } };
      const timeout = setTimeout(() => done([]), 60000);

      chrome.windows.create({
        url,
        type: "popup",
        focused: false, // Don't steal focus from our extension popup
        width: 1000,
        height: 800,
        left: -10000,   // Place it off-screen
        top: 0
      }, (newWindow) => {
        const tabId = newWindow.tabs[0].id;

        function onUpdated(updatedId, changeInfo) {
          if (updatedId !== tabId || changeInfo.status !== "complete") return;
          chrome.tabs.onUpdated.removeListener(onUpdated);

          // Wait 8s for LinkedIn's React to render the detail page
          // (manifest auto-injects content.js — no manual injection needed)
          setTimeout(() => {
            chrome.tabs.sendMessage(
              tabId,
              { action: "scrapeDetailSection", sectionType },
              (r) => {
                if (chrome.runtime.lastError) {
                  // Content script might still be initializing — retry once after 5s
                  setTimeout(() => {
                    chrome.tabs.sendMessage(
                      tabId,
                      { action: "scrapeDetailSection", sectionType },
                      (r2) => cleanup(r2?.data || [], newWindow.id)
                    );
                  }, 5000);
                  return;
                }
                cleanup(r?.data || [], newWindow.id);
              }
            );
          }, 8000);
        }

        function cleanup(data, windowId) {
          clearTimeout(timeout);
          if (windowId) chrome.windows.remove(windowId).catch(() => {});
          done(data);
        }

        chrome.tabs.onUpdated.addListener(onUpdated);
      });
    });
  }


  function handleScrapeResponse(resp) {
    if (!resp?.success) {
      setStatus("error", "❌", resp?.error || "Failed to scrape profile. Make sure you're on a LinkedIn profile page.");
      els.btnScrapeProfile.disabled = false;
      return;
    }

    profileData = resp.data;
    chrome.storage.local.set({ cvProfileData: profileData });
    populateProfileTab(profileData);
    updateRawJson(profileData);

    // Build summary
    const sections = profileData._debug?.sectionsFound || [];
    const method = profileData._debug?.method || "unknown";
    const summary = [
      `Name: ${profileData.name || "–"}`,
      `Method: ${method}`,
      `Sections: ${sections.length > 0 ? sections.join(", ") : "none found"}`,
      `Exp: ${(profileData.experience || []).length}`,
      `Edu: ${(profileData.education || []).length}`,
      `Skills: ${(profileData.technicalSkills || []).length}`,
    ].join(" | ");

    setStatus("success", "✅", `Scraped: ${summary}`);
    els.btnScrapeProfile.disabled = false;
    updateGenerateButton();

    // Auto-switch to Profile Data tab to show results
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    document.querySelectorAll(".tab-content").forEach((tc) => tc.classList.remove("active"));
    document.querySelector('[data-tab="profile"]').classList.add("active");
    $("#tab-profile").classList.add("active");
  }



  // ─── Job Description Capture ───────────────────────────────────
  function handleCaptureJob() {
    getActiveTab((tab) => {
      chrome.tabs.sendMessage(tab.id, { action: "scrapeJob" }, (resp) => {
        if (chrome.runtime.lastError || !resp?.success) {
          setStatus("error", "❌", "Failed to capture job description.");
          return;
        }

        const job = resp.data;
        let text = "";
        if (job.Position) text += `Position: ${job.Position}\n`;
        if (job.Company) text += `Company: ${job.Company}\n`;
        if (job.Location) text += `Location: ${job.Location}\n\n`;
        if (job["About The Role"]) text += job["About The Role"];

        els.jobDescription.value = text.trim();
        setStatus("success", "✅", `Job captured: ${job.Position || "Unknown Position"}`);
        updateGenerateButton();
      });
    });
  }

  // ─── CV Generation ─────────────────────────────────────────────
  async function handleGenerate() {
    // Read latest values from profile fields
    syncProfileFromFields();

    if (!profileData) {
      setStatus("error", "❌", "No profile data. Scrape your profile first.");
      return;
    }

    const jobText = els.jobDescription.value.trim();
    if (!jobText) {
      setStatus("error", "❌", "Please provide a job description.");
      return;
    }

    const template = els.templateSelect.value;

    // Build payload matching the backend's expected format
    const payload = {
      student_data: {
        name: profileData.name || "",
        email: profileData.email || "",
        phone: profileData.phone || "",
        address: profileData.address || "",
        linkedIn: profileData.linkedIn || "",
        github: profileData.github || "",
        summary: profileData.summary || "",
        headline: profileData.headline || "",
        education: profileData.education || [],
        experience: profileData.experience || [],
        projects: profileData.projects || [],
        technicalSkills: profileData.technicalSkills || [],
        certifications: profileData.certifications || [],
        volunteer: profileData.volunteer || [],
        languages: profileData.languages || [],
        references: profileData.references || [],
        honors_awards: profileData.honors_awards || [],
      },
      job_data: {
        raw_description: jobText,
      },
      template_name: template,
    };

    // Show progress
    els.btnGenerate.disabled = true;
    els.downloadArea.classList.add("hidden");
    els.progressContainer.classList.remove("hidden");
    els.progressFill.classList.add("indeterminate");
    els.progressLabel.textContent = "Sending to AI pipeline…";
    setStatus("info", "⏳", "Generating your CV – this may take 30-60 seconds…");

    try {
      const resp = await fetch(`${API_BASE}/generate-and-compile/`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `Server error: ${resp.status}`);
      }

      const result = await resp.json();

      latexCode = result.latex_code || null;
      pdfBytes = result.pdf_base64 || null;

      els.progressFill.classList.remove("indeterminate");
      els.progressFill.style.width = "100%";
      els.progressLabel.textContent = "Complete!";

      setTimeout(() => {
        els.progressContainer.classList.add("hidden");
        els.downloadArea.classList.remove("hidden");
        els.btnDownloadPdf.disabled = !pdfBytes;
        els.btnCopyLatex.disabled = !latexCode;
        setStatus("success", "✅", "CV generated successfully!");
        els.btnGenerate.disabled = false;
      }, 600);
    } catch (err) {
      els.progressContainer.classList.add("hidden");
      setStatus("error", "❌", `Generation failed: ${err.message}`);
      els.btnGenerate.disabled = false;
    }
  }

  // ─── Download / Copy ────────────────────────────────────────────
  function handleDownloadPdf() {
    if (!pdfBytes) return;
    const byteChars = atob(pdfBytes);
    const byteArray = new Uint8Array(byteChars.length);
    for (let i = 0; i < byteChars.length; i++) {
      byteArray[i] = byteChars.charCodeAt(i);
    }
    const blob = new Blob([byteArray], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `CV_${profileData?.name?.replace(/\s+/g, "_") || "output"}.pdf`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleCopyLatex() {
    if (!latexCode) return;
    navigator.clipboard.writeText(latexCode).then(() => {
      els.btnCopyLatex.textContent = "✓ Copied!";
      setTimeout(() => (els.btnCopyLatex.textContent = "Copy LaTeX Code"), 2000);
    });
  }

  // ─── Raw JSON Tab Handlers ──────────────────────────────────────
  function handleCopyJson() {
    const json = els.rawJsonOutput.value;
    if (!json) return;
    navigator.clipboard.writeText(json).then(() => {
      els.btnCopyJson.textContent = "✓ Copied!";
      setTimeout(() => (els.btnCopyJson.textContent = "📋 Copy"), 2000);
    });
  }

  function handleDebugDom() {
    getActiveTab((tab) => {
      if (!tab?.id) {
        els.debugOutput.classList.remove("hidden");
        els.debugText.value = "No active tab found.";
        return;
      }
      chrome.tabs.sendMessage(tab.id, { action: "debugDom" }, (resp) => {
        els.debugOutput.classList.remove("hidden");
        if (chrome.runtime.lastError) {
          els.debugText.value = `Error: ${chrome.runtime.lastError.message}\n\nContent script may not be loaded on this page.`;
          return;
        }
        if (resp?.success) {
          els.debugText.value = JSON.stringify(resp.data, null, 2);
        } else {
          els.debugText.value = `Debug failed: ${resp?.error || "Unknown error"}`;
        }
      });
    });
  }

  function handleDebugItems() {
    getActiveTab((tab) => {
      if (!tab?.id) {
        els.debugOutput.classList.remove("hidden");
        els.debugText.value = "No active tab found.";
        return;
      }
      chrome.tabs.sendMessage(tab.id, { action: "debugItems" }, (resp) => {
        els.debugOutput.classList.remove("hidden");
        if (chrome.runtime.lastError) {
          // Content script might not be loaded — inject it first
          chrome.scripting.executeScript(
            { target: { tabId: tab.id }, files: ["content.js"] },
            () => {
              if (chrome.runtime.lastError) {
                els.debugText.value = `Cannot inject: ${chrome.runtime.lastError.message}`;
                return;
              }
              setTimeout(() => {
                chrome.tabs.sendMessage(tab.id, { action: "debugItems" }, (r2) => {
                  els.debugText.value = r2?.success
                    ? JSON.stringify(r2.data, null, 2)
                    : `Error: ${r2?.error || "Unknown"}`;
                });
              }, 500);
            }
          );
          return;
        }
        if (resp?.success) {
          els.debugText.value = JSON.stringify(resp.data, null, 2);
        } else {
          els.debugText.value = `Debug Items failed: ${resp?.error || "Unknown error"}`;
        }
      });
    });
  }

  function handleClearStorage() {
    chrome.storage.local.remove("cvProfileData", () => {
      profileData = null;
      els.profileSummary.classList.remove("hidden");
      els.profileFields.classList.add("hidden");
      els.rawJsonOutput.value = "";
      setStatus("info", "ℹ️", "Stored profile data cleared.");
      updateGenerateButton();
    });
  }

  function updateRawJson(data) {
    // Remove _debug from the display copy for cleanliness, but show it in a separate section
    const displayData = { ...data };
    const debugInfo = displayData._debug;
    delete displayData._debug;

    let jsonStr = JSON.stringify(displayData, null, 2);
    if (debugInfo) {
      jsonStr += "\n\n// ─── Debug Info ───\n" + JSON.stringify(debugInfo, null, 2);
    }
    els.rawJsonOutput.value = jsonStr;
  }

  // ─── Profile Tab Management ─────────────────────────────────────
  function populateProfileTab(data) {
    els.profileSummary.classList.add("hidden");
    els.profileFields.classList.remove("hidden");
    els.profileName.value = data.name || "";
    els.profileEmail.value = data.email || "";
    els.profilePhone.value = data.phone || "";
    els.profileAddress.value = data.address || "";
    els.profileLinkedIn.value = data.linkedIn || "";
    els.profileGithub.value = data.github || "";
    els.profileSummaryText.value = data.summary || data.headline || "";

    // Experience
    const exp = data.experience || [];
    els.countExperience.textContent = exp.length;
    els.previewExperience.textContent = exp.length > 0
      ? exp.map(e => `• ${e.title} @ ${e.company} (${e.duration})`).join("\n")
      : "– No experience found";

    // Education
    const edu = data.education || [];
    els.countEducation.textContent = edu.length;
    els.previewEducation.textContent = edu.length > 0
      ? edu.map(e => `• ${e.degree || e.institution} @ ${e.institution} (${e.duration})`).join("\n")
      : "– No education found";

    // Skills
    const skills = data.technicalSkills || [];
    els.countSkills.textContent = skills.length;
    els.previewSkills.textContent = skills.length > 0
      ? skills.join(", ")
      : "– No skills found";

    // Projects
    const proj = data.projects || [];
    els.countProjects.textContent = proj.length;
    els.previewProjects.textContent = proj.length > 0
      ? proj.map(p => `• ${p.title}: ${p.description || "–"}`).join("\n")
      : "– No projects found";

    // Certifications
    const certs = data.certifications || [];
    els.countCerts.textContent = certs.length;
    els.previewCerts.textContent = certs.length > 0
      ? certs.map(c => `• ${c.title} – ${c.organization}`).join("\n")
      : "– No certifications found";

    // Languages
    const langs = data.languages || [];
    els.countLangs.textContent = langs.length;
    els.previewLangs.textContent = langs.length > 0
      ? langs.map(l => `• ${l.language} (${l.proficiency})`).join("\n")
      : "– No languages found";
  }

  /** Read editable fields back into profileData before generating. */
  function syncProfileFromFields() {
    if (!profileData) return;
    profileData.name = els.profileName.value.trim();
    profileData.email = els.profileEmail.value.trim();
    profileData.phone = els.profilePhone.value.trim();
    profileData.address = els.profileAddress.value.trim();
    profileData.linkedIn = els.profileLinkedIn.value.trim();
    profileData.github = els.profileGithub.value.trim();
    profileData.summary = els.profileSummaryText.value.trim();
    chrome.storage.local.set({ cvProfileData: profileData });
  }

  function loadStoredProfile() {
    chrome.storage.local.get("cvProfileData", (result) => {
      if (result.cvProfileData) {
        profileData = result.cvProfileData;
        populateProfileTab(profileData);
        updateRawJson(profileData);
      }
    });
  }

  // ─── Helpers ────────────────────────────────────────────────────
  function setStatus(type, icon, text) {
    els.statusBanner.className = `status-banner ${type}`;
    els.statusIcon.textContent = icon;
    els.statusText.textContent = text;
  }

  function updateGenerateButton() {
    const hasProfile = !!profileData;
    const hasJob = els.jobDescription.value.trim().length > 0;
    els.btnGenerate.disabled = !(hasProfile && hasJob);
  }

  function getActiveTab(callback) {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      callback(tabs?.[0]);
    });
  }
})();
