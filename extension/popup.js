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
  }

  // ─── Profile Scraping ──────────────────────────────────────────
  function handleScrapeProfile() {
    els.btnScrapeProfile.disabled = true;
    setStatus("info", "⏳", "Scraping profile…");

    getActiveTab((tab) => {
      chrome.tabs.sendMessage(tab.id, { action: "scrapeProfile" }, (resp) => {
        if (chrome.runtime.lastError || !resp?.success) {
          setStatus("error", "❌", resp?.error || "Failed to scrape profile. Make sure you're on a LinkedIn profile page.");
          els.btnScrapeProfile.disabled = false;
          return;
        }

        profileData = resp.data;
        chrome.storage.local.set({ cvProfileData: profileData });
        populateProfileTab(profileData);
        setStatus("success", "✅", `Profile scraped: ${profileData.name || "Unknown"}`);
        els.btnScrapeProfile.disabled = false;
        updateGenerateButton();
      });
    });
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
    els.profileSummaryText.value = data.summary || "";
    els.previewExperience.textContent = JSON.stringify(data.experience || [], null, 2);
    els.previewEducation.textContent = JSON.stringify(data.education || [], null, 2);
    els.previewSkills.textContent = (data.technicalSkills || []).join(", ") || "–";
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
