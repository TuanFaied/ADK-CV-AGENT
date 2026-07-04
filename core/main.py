import os
import json
import asyncio
import logging
from typing import Dict
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from .agents import cv_content_optimizer, latex_designer
from .tools import get_local_template

logger = logging.getLogger(__name__)

MAX_RETRIES = 3
BASE_DELAY = 20  # seconds

async def run_adk_pipeline(student_details: dict, job_description: dict, template_name: str = "mteck_resume") -> dict:
    """Executes the optimized two-stage CV Generation pipeline using Google ADK.
    
    Architecture Note (For Kaggle Evaluation):
    This implements a sequential multi-agent workflow where:
    1. Content Optimizer Agent: Processes raw inputs into structured Pydantic JSON.
    2. LaTeX Designer Agent: Takes the JSON state and compiles it into a final LaTeX document.
    
    State is managed ephemerally via Google ADK InMemorySessionService to ensure 
    no cross-contamination between generation requests, prioritizing data security.
    
    Args:
        student_details: Dictionary containing the student's profile/details.
        job_description: Dictionary containing the job description/responsibilities.
        template_name: The name of the local LaTeX template to use.
        
    Returns:
        Dictionary indicating status and either the raw LaTeX code or failure message.
    """
    # Initialize the ephemeral session service for this run
    session_service = InMemorySessionService()
    session_id = "s-cv-generation"
    app_name = "cv-generation-app"
    user_id = "user"
    
    await session_service.create_session(app_name=app_name, user_id=user_id, session_id=session_id)
    
    # ----------------------------------------------------
    # Stage 1: Content Optimization (ADK Agent 1)
    # ----------------------------------------------------
    # We initialize the Runner with the cv_content_optimizer agent.
    # This agent is equipped with strict instructions to output JSON only, 
    # preventing hallucinated conversational filler.
    optimizer_runner = Runner(agent=cv_content_optimizer, app_name=app_name, session_service=session_service)
    
    optimizer_prompt = f"""
                        Please optimize the following student details to align with the job description.

                        JOB DESCRIPTION:
                        {json.dumps(job_description, indent=2)}

                        STUDENT DETAILS:
                        {json.dumps(student_details, indent=2)}
                        """
    
    print("Stage 1: Running Content Optimization...")
    for attempt in range(MAX_RETRIES + 1):
        try:
            # Create fresh session for each retry to avoid stale state
            if attempt > 0:
                session_service = InMemorySessionService()
                await session_service.create_session(app_name=app_name, user_id=user_id, session_id=session_id)
                optimizer_runner = Runner(agent=cv_content_optimizer, app_name=app_name, session_service=session_service)

            async for event in optimizer_runner.run_async(
                user_id=user_id,
                session_id=session_id,
                new_message=types.Content(role="user", parts=[types.Part.from_text(text=optimizer_prompt)]),
            ):
                pass
            break  # Success — exit retry loop
        except Exception as e:
            if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e):
                if attempt < MAX_RETRIES:
                    delay = BASE_DELAY * (2 ** attempt)
                    logger.warning(f"Rate limited (attempt {attempt + 1}/{MAX_RETRIES + 1}). Retrying in {delay}s...")
                    print(f"Rate limited. Retrying in {delay} seconds (attempt {attempt + 1})...")
                    await asyncio.sleep(delay)
                else:
                    return {"status": "failed", "message": f"API rate limit exceeded after {MAX_RETRIES + 1} attempts. Please try again later or upgrade your API plan."}
            else:
                return {"status": "failed", "message": f"Content optimization failed: {str(e)}"}
        
    # Retrieve the structured output from state
    session = await session_service.get_session(app_name=app_name, user_id=user_id, session_id=session_id)
    optimized_content = session.state.get("optimized_content")
    
    if not optimized_content:
        return {"status": "failed", "message": "Failed to generate optimized CV content JSON."}
        
    print("Stage 1 complete. Structured JSON obtained successfully.")
    
    # ----------------------------------------------------
    # Stage 2: LaTeX Design and Assembly (ADK Agent 2)
    # ----------------------------------------------------
    # Load selected LaTeX template
    template_code = get_local_template(template_name)
    if template_code.startswith("Template '") and "not found" in template_code:
        return {"status": "failed", "message": template_code}
        
    designer_runner = Runner(agent=latex_designer, app_name=app_name, session_service=session_service)
    
    designer_prompt = f"""
                        Take the optimized CV content JSON and inject it into the provided LaTeX template code.

                        OPTIMIZED CV CONTENT JSON:
                        {json.dumps(optimized_content, indent=2)}

                        LATEX TEMPLATE CODE:
                        {template_code}
                        """

    print(f"Stage 2: Assembling CV using template '{template_name}'...")
    final_latex_response = ""
    for attempt in range(MAX_RETRIES + 1):
        try:
            if attempt > 0:
                session_service = InMemorySessionService()
                await session_service.create_session(app_name=app_name, user_id=user_id, session_id=session_id)
                designer_runner = Runner(agent=latex_designer, app_name=app_name, session_service=session_service)
                final_latex_response = ""

            async for event in designer_runner.run_async(
                user_id=user_id,
                session_id=session_id,
                new_message=types.Content(role="user", parts=[types.Part.from_text(text=designer_prompt)]),
            ):
                if event.content and event.content.parts:
                    for part in event.content.parts:
                        if part.text:
                            final_latex_response += part.text
            break  # Success
        except Exception as e:
            if "429" in str(e) or "RESOURCE_EXHAUSTED" in str(e):
                if attempt < MAX_RETRIES:
                    delay = BASE_DELAY * (2 ** attempt)
                    print(f"Rate limited on Stage 2. Retrying in {delay} seconds (attempt {attempt + 1})...")
                    await asyncio.sleep(delay)
                else:
                    return {"status": "failed", "message": f"API rate limit exceeded during LaTeX assembly after {MAX_RETRIES + 1} attempts."}
            else:
                return {"status": "failed", "message": f"LaTeX assembly failed: {str(e)}"}
                    
    return {"status": "success", "raw_response": final_latex_response}

# For backward compatibility / testing
def crew_main():
    """Wrapper function to align with the original FastAPI calling pattern."""
    class ADKWrapper:
        def kickoff(self, inputs: dict):
            # Run the async pipeline inside the event loop
            try:
                loop = asyncio.get_event_loop()
            except RuntimeError:
                loop = asyncio.new_event_loop()
                asyncio.set_event_loop(loop)
                
            # We hardcode 'mteck_resume' as default template, but can be overridden
            result_dict = loop.run_until_complete(
                run_adk_pipeline(
                    student_details=inputs.get("student_details", {}),
                    job_description=inputs.get("job_description", {}),
                    template_name="mteck_resume"
                )
            )
            
            # CrewAI returns an object with a .raw attribute
            class CrewAIStyleResult:
                def __init__(self, data):
                    if data["status"] == "success":
                        self.raw = data["raw_response"]
                    else:
                        self.raw = f"Error: {data.get('message', 'Unknown error')}"
                        
            return CrewAIStyleResult(result_dict)
            
    return ADKWrapper()
