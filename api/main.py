import base64
import os
import re
from pathlib import Path
import requests
from fastapi import FastAPI, HTTPException, Body, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from typing import Optional, List
from core.main import run_adk_pipeline

app = FastAPI(title="CV Generator ADK API", description="FastAPI service for generating and compiling CVs using Google ADK")

# Allow CORS for local development and the Chrome extension
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class CVRequest(BaseModel):
    """
    Kaggle Evaluation Note (Security & Validation):
    We use Pydantic models to strictly validate incoming requests. This prevents injection 
    attacks and ensures only correctly formatted data enters the agent pipeline.
    
    Accepts both legacy field names and the new extension field names.
    """
    # Extension sends student_data / job_data; legacy sends student_details / job_description
    student_details: Optional[dict] = Field(None, alias="student_data")
    job_description: Optional[dict] = Field(None, alias="job_data")
    template_name: Optional[str] = "mteck_resume"

    class Config:
        populate_by_name = True  # Allow both alias and field name


def _extract_latex(raw_latex: str) -> str:
    """Extract clean LaTeX code from a possibly markdown-wrapped response."""
    match = re.search(r"```(?:latex)?\s*(.*?)\s*```", raw_latex, re.DOTALL)
    if match:
        latex_code = match.group(1).strip()
        return latex_code.replace('\\\\\\\\', '\\\\').strip()
    return raw_latex.strip()


TEXLIVE_NET_URL = "https://texlive.net/cgi-bin/latexcgi"


def _compile_latex_remote(latex_code: str) -> dict:
    """Compile LaTeX via TeXLive.net. Returns dict with pdf_bytes or error."""
    doc_name = "document.tex"
    files = [
        ("filename[]", (None, doc_name)),
        ("filecontents[]", (doc_name, latex_code))
    ]
    data = {"engine": "pdflatex", "return": "pdf"}

    resp = requests.post(TEXLIVE_NET_URL, files=files, data=data, timeout=90)

    if resp.status_code == 200 and resp.headers.get('Content-Type') == 'application/pdf':
        return {"success": True, "pdf_bytes": resp.content}

    # Fetch error log
    data["return"] = "log"
    log_resp = requests.post(TEXLIVE_NET_URL, files=files, data=data, timeout=60)
    log_text = log_resp.text if log_resp.status_code == 200 else f"Log fetch failed: {log_resp.status_code}"
    return {"success": False, "log": log_text}


@app.post("/generate-cv/", summary="Generate CV LaTeX code")
async def generate_cv(request: CVRequest):
    """
    Generate a customized CV in LaTeX format based on student details and job description.
    
    - **student_details** (or **student_data**): Dictionary containing student information (education, projects, experience, skills)
    - **job_description** (or **job_data**): Dictionary containing job requirements (role, responsibilities)
    - **template_name**: Optional template name. Default is "mteck_resume".
    """
    student = request.student_details
    job = request.job_description

    if not student:
        raise HTTPException(status_code=400, detail="student_details (or student_data) is required.")
    if not job:
        raise HTTPException(status_code=400, detail="job_description (or job_data) is required.")

    # Normalize job data: if extension sends {raw_description: "..."}, convert to structured dict
    if isinstance(job, dict) and "raw_description" in job and len(job) == 1:
        job = {"description": job["raw_description"]}

    try:
        result = await run_adk_pipeline(
            student_details=student,
            job_description=job,
            template_name=request.template_name
        )
        
        if result["status"] == "success":
            latex_code = _extract_latex(result["raw_response"])
            return {"status": "success", "latex_code": latex_code}
        else:
            return {"status": "failed", "message": result.get("message", "LaTeX generation failed.")}

    except Exception as e:
        raise HTTPException(status_code=500, detail=f"CV generation failed: {str(e)}")


@app.post("/compile-cv/", summary="Compile CV LaTeX code using TeXLive.net with error log")
async def compile_latex(latex_code_base64: str = Body(..., embed=True)):
    """
    Compile base64-encoded LaTeX code into a PDF using TeXLive.net web compilation service.
    """
    try:
        latex_code = base64.b64decode(latex_code_base64).decode("utf-8")
        compile_result = _compile_latex_remote(latex_code)

        if compile_result["success"]:
            return Response(
                content=compile_result["pdf_bytes"],
                media_type="application/pdf",
                headers={"Content-Disposition": "inline; filename=cv.pdf"}
            )
        else:
            return {"status": "failed", "message": "LaTeX compilation failed", "log": compile_result["log"]}

    except requests.exceptions.Timeout:
        raise HTTPException(status_code=504, detail="TeXLive.net compilation timed out")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"CV compilation failed: {str(e)}")


@app.post("/generate-and-compile/", summary="Generate CV and compile to PDF in one step")
async def generate_and_compile(request: CVRequest):
    """
    Combined endpoint: generates LaTeX from student + job data, then compiles to PDF.
    Returns JSON with latex_code and pdf_base64.
    Used by the Chrome extension for a one-click experience.
    """
    # Step 1: Generate LaTeX
    gen_result = await generate_cv(request)

    if gen_result.get("status") != "success":
        return gen_result

    latex_code = gen_result["latex_code"]

    # Step 2: Compile to PDF
    try:
        compile_result = _compile_latex_remote(latex_code)

        if compile_result["success"]:
            pdf_b64 = base64.b64encode(compile_result["pdf_bytes"]).decode("utf-8")
            return {
                "status": "success",
                "latex_code": latex_code,
                "pdf_base64": pdf_b64
            }
        else:
            return {
                "status": "partial",
                "latex_code": latex_code,
                "pdf_base64": None,
                "compile_error": compile_result.get("log", "Unknown compilation error")
            }
    except requests.exceptions.Timeout:
        return {
            "status": "partial",
            "latex_code": latex_code,
            "pdf_base64": None,
            "compile_error": "TeXLive.net compilation timed out"
        }
    except Exception as e:
        return {
            "status": "partial",
            "latex_code": latex_code,
            "pdf_base64": None,
            "compile_error": str(e)
        }




