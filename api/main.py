import base64
import os
import re
from pathlib import Path
import requests
from fastapi import FastAPI, HTTPException, Body, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from typing import Optional
from core.main import run_adk_pipeline

app = FastAPI(title="CV Generator ADK API", description="FastAPI service for generating and compiling CVs using Google ADK")

# Allow CORS for local development
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class CVRequest(BaseModel):
    job_description: dict
    student_details: dict
    template_name: Optional[str] = "mteck_resume"

@app.post("/generate-cv/", summary="Generate CV LaTeX code")
async def generate_cv(request: CVRequest):
    """
    Generate a customized CV in LaTeX format based on student details and job description.
    
    - **student_details**: Dictionary containing student information (education, projects, experience, skills)
    - **job_description**: Dictionary containing job requirements (role, responsibilities)
    - **template_name**: Optional template name. Default is "mteck_resume".
    """
    try:
        result = await run_adk_pipeline(
            student_details=request.student_details,
            job_description=request.job_description,
            template_name=request.template_name
        )
        
        if result["status"] == "success":
            raw_latex = result["raw_response"]
            # Extract LaTeX code from markdown block
            match = re.search(r"```latex\s*(.*?)\s*```", raw_latex, re.DOTALL)
            if match:
                latex_code = match.group(1).strip()
                cleaned_latex = latex_code.replace('\\\\', '\\').strip()
                return {"status": "success", "latex": cleaned_latex}
            else:
                # Fallback if the agent didn't wrap it in a code block
                return {"status": "success", "latex": raw_latex.strip()}
        else:
            return {"status": "failed", "message": result.get("message", "LaTeX generation failed.")}

    except Exception as e:
        raise HTTPException(status_code=500, detail=f"CV generation failed: {str(e)}")


TEXLIVE_NET_URL = "https://texlive.net/cgi-bin/latexcgi"

@app.post("/compile-cv/", summary="Compile CV LaTeX code using TeXLive.net with error log")
async def compile_latex(latex_code_base64: str = Body(..., embed=True)):
    """
    Compile base64-encoded LaTeX code into a PDF using TeXLive.net web compilation service.
    """
    try:
        # Decode base64 LaTeX
        latex_code = base64.b64decode(latex_code_base64).decode("utf-8")
        doc_name = "document.tex"

        files = [
            ("filename[]", (None, doc_name)),
            ("filecontents[]", (doc_name, latex_code))
        ]

        data = {
            "engine": "pdflatex",  # Use pdflatex for compatibility
            "return": "pdf",       # Default return PDF
        }

        # Send POST request to TeXLive.net
        response = requests.post(TEXLIVE_NET_URL, files=files, data=data, timeout=90)

        # If PDF returned successfully
        if response.status_code == 200 and response.headers.get('Content-Type') == 'application/pdf':
            return Response(
                content=response.content,
                media_type="application/pdf",
                headers={"Content-Disposition": "inline; filename=cv.pdf"}
            )
        else:
            # If PDF not generated, try getting the log
            data["return"] = "log"
            log_response = requests.post(TEXLIVE_NET_URL, files=files, data=data, timeout=60)

            if log_response.status_code == 200:
                log_text = log_response.text
            else:
                log_text = f"Failed to retrieve log, status code: {log_response.status_code}"
            
            return {
                "status": "failed",
                "message": "LaTeX compilation failed",
                "log": log_text
            }

    except requests.exceptions.Timeout:
        raise HTTPException(status_code=504, detail="TeXLive.net compilation timed out")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"CV compilation failed: {str(e)}")
