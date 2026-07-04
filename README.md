# CV-Agent: AI-Powered Resume Tailoring

CV-Agent is an automated system designed for the Kaggle Capstone Project (Concierge Agents track) that seamlessly tailors a candidate's CV to a specific job description. By combining Google's Agent Development Kit (ADK) with a FastAPI backend, this project solves the tedious and time-consuming problem of manually adjusting resumes for every application.

## 🚀 The Problem & Solution
**Problem:** Job seekers spend hours tweaking their resumes to match specific job descriptions to bypass Applicant Tracking Systems (ATS), leading to fatigue and inefficiency.
**Solution:** CV-Agent acts as a personal concierge. It takes a base student profile and a job description, uses LLM Agents to intelligently extract and rewrite the most relevant experiences, and finally compiles a beautiful, ATS-friendly LaTeX PDF—all via a single API call or Chrome Extension click.

## 🏗 Architecture

```mermaid
graph TD
    A[Client/Chrome Extension] -->|Job & Profile Data| B(FastAPI Backend)
    B --> C{Google ADK Runner}
    
    subgraph Agentic Workflow
    C -->|Stage 1: Content Opt| D[CV Content Optimizer Agent]
    D -.->|Structured JSON| E[LaTeX Designer Agent]
    end
    
    E -->|LaTeX Code| B
    B -->|Compile Request| F[TeXLive.net Cloud Compiler]
    F -->|PDF Bytes| B
    B -->|Tailored PDF| A
```

## ⚙️ Key Concepts Demonstrated
- **Agent / Multi-agent system (ADK)**: A dual-agent pipeline (`cv_content_optimizer` and `latex_designer`) orchestrates the generation process.
- **Deployability**: Fully containerized using Docker for instant local or cloud deployment.
- **Security Features**: Implementation of strict schema validation via Pydantic and secure `.env` secret management.
- **Antigravity**: Built alongside Google's Antigravity AI assistant.

## 🛠️ Setup Instructions

### Prerequisites
- Python 3.10+
- `uv` (recommended) or `pip`
- Google Gemini API Key

### Local Installation (using uv)

1. **Clone the repository:**
   ```bash
   git clone https://github.com/your-username/CV-agent.git
   cd CV-agent
   ```

2. **Configure Environment Variables:**
   Create a `.env` file in the root directory and add your Google Gemini API key. Ensure this file is never committed to version control.
   ```env
   GEMINI_API_KEY=your_api_key_here
   ```

3. **Install Dependencies:**
   ```bash
   uv venv
   # On Windows: .venv\Scripts\activate
   # On Unix: source .venv/bin/activate
   uv pip install -r requirements.txt
   ```

4. **Run the API Server:**
   ```bash
   uvicorn api.main:app --reload --host 0.0.0.0 --port 8000
   ```
   The API will be available at `http://localhost:8000`. You can access the Swagger UI at `http://localhost:8000/docs`.

### Docker Deployment

1. **Build the image:**
   ```bash
   docker build -t cv-agent .
   ```

2. **Run the container:**
   ```bash
   docker run -d -p 8000:8000 --env-file .env cv-agent
   ```

## 🛡️ Security Note
**Never commit your `.env` file.** This project uses `.gitignore` to prevent secret leakage. The FastAPI endpoints validate all inputs using robust Pydantic schemas to ensure data integrity and security.