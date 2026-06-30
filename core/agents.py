import os
from pydantic import BaseModel, Field
from typing import List, Optional
from google.adk.agents import Agent
from google.adk.tools import FunctionTool
from .tools import get_local_template, search_overleaf_template
from dotenv import load_dotenv

# Load environment variables
load_dotenv()

# Setup API Key for Gemini
os.environ["GOOGLE_API_KEY"] = os.getenv("GEMINI_API_KEY", "")

# Configurable model name via .env (default: gemini-2.5-flash for generous free tier)
MODEL_NAME = os.getenv("MODEL_NAME", "gemini-2.5-flash")

# ---------------------------------------------------------
# Pydantic Schemas for Structured CV Content (Optimization)
# ---------------------------------------------------------

class EducationItem(BaseModel):
    degree: str = Field(description="Degree name (e.g. BSc in Computer Engineering)")
    institution: str = Field(description="Institution name")
    duration: str = Field(description="Duration (e.g. March 2021 - Present)")

class ProjectItem(BaseModel):
    title: str = Field(description="Project title")
    description: str = Field(description="Action-oriented description of what was done, using STAR format, optimized for target job keywords.")
    duration: str = Field(description="Project duration")

class ExperienceItem(BaseModel):
    title: str = Field(description="Job title/role name")
    company: str = Field(description="Company/organization name")
    duration: str = Field(description="Duration (e.g. June 2021 - August 2021)")
    description: str = Field(description="Bullet points describing achievements using STAR format, optimized for ATS and job description.")

class CertificationItem(BaseModel):
    title: str = Field(description="Certification title")
    organization: str = Field(description="Issuing organization")
    date: str = Field(description="Date obtained")

class VolunteerItem(BaseModel):
    title: str = Field(description="Volunteer role")
    organization: str = Field(description="Organization")
    duration: str = Field(description="Duration")
    description: str = Field(description="Brief description of the volunteer activity")

class LanguageItem(BaseModel):
    language: str = Field(description="Language name")
    proficiency: str = Field(description="Proficiency level (e.g. Native, Professional)")

class ReferenceItem(BaseModel):
    name: str = Field(description="Reference contact name")
    designation: str = Field(description="Job title/designation")
    company: str = Field(description="Company")
    phone: str = Field(description="Phone number")
    email: str = Field(description="Email address")

class AwardItem(BaseModel):
    title: str = Field(description="Award title")
    organization: str = Field(description="Organization")
    date: str = Field(description="Date received")

class OptimizedCVContent(BaseModel):
    name: str = Field(description="Full name")
    email: str = Field(description="Email address")
    phone: str = Field(description="Phone number")
    address: str = Field(description="Physical address")
    linkedIn: Optional[str] = Field(None, description="LinkedIn profile URL")
    github: Optional[str] = Field(None, description="GitHub profile URL")
    summary: str = Field(description="A brief, high-impact professional summary optimized for the job role.")
    education: List[EducationItem] = Field(default_factory=list)
    experience: List[ExperienceItem] = Field(default_factory=list)
    projects: List[ProjectItem] = Field(default_factory=list)
    technicalSkills: List[str] = Field(default_factory=list, description="List of technical and soft skills mapped to target job requirements.")
    certifications: List[CertificationItem] = Field(default_factory=list)
    volunteer: List[VolunteerItem] = Field(default_factory=list)
    languages: List[LanguageItem] = Field(default_factory=list)
    references: List[ReferenceItem] = Field(default_factory=list)
    honors_awards: List[AwardItem] = Field(default_factory=list)

# ---------------------------------------------------------
# ADK Agents Definition
# ---------------------------------------------------------

# 1. CV Content Optimizer Agent
# Extracts key requirements, rewrites experiences into STAR achievements, and maps skills.
# Uses response_schema/output_schema to guarantee a clean structured output, saving massive tokens.
cv_content_optimizer = Agent(
    name="cv_content_optimizer",
    model=MODEL_NAME,
    instruction="""You are a Career Content Expert and Senior HR Analyst.
Your goal is to optimize the student's profile content for the target job description and ensure high ATS compliance.
Analyze the job description requirements and the student's details, and do the following:
1. Identify and highlight matching keywords and priority skills.
2. Rewrite the work experiences and project descriptions into STAR-formatted (Situation, Task, Action, Result) achievements, keeping them concise and impactful.
3. Write a compelling professional summary / opening statement that connects the student's profile directly to the internship or job role.
4. Filter out any skills or details that are completely irrelevant to the job role to keep it targeted.
5. Fill in all sections requested in the output schema.
""",
    output_schema=OptimizedCVContent,
    output_key="optimized_content"
)

# 2. LaTeX Designer Agent
# Takes the optimized JSON CV content and selected template code, and outputs final LaTeX code.
latex_designer = Agent(
    name="latex_designer",
    model=MODEL_NAME,
    instruction="""You are a LaTeX Template Specialist and CV Design Engineer with master-level LaTeX typesetting skills.
Your task is to take the optimized CV content (in JSON format) and the selected template's LaTeX code, and generate a complete, finished LaTeX document.

Follow these strict guidelines:
1. **Adhere to the Template**: Retain all structural elements, macros, document class definitions, packages, spacing rules, and colors from the provided template.
2. **Inject the Content**: Replace the placeholder text in the template with the student's optimized details (from the JSON state).
3. **No Hallucinations**: Do not introduce any new LaTeX packages or external code. Ensure all packages used are compatible with `pdflatex`.
4. **Compile-ability**: Make sure the generated LaTeX compiles without any syntax errors. Double-check closing braces, escape characters (like using \\_ instead of _ in URLs or text), and environmental closures.
5. **Output Format**: Output ONLY the complete LaTeX code wrapped in a ```latex ... ``` markdown code block. Do not write any conversational responses or explanations outside of that block.
"""
)
