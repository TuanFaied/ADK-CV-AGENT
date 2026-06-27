from crewai import Agent, Task, Crew, LLM
from langchain_google_genai import ChatGoogleGenerativeAI
import os

# Set your Gemini API key
os.environ["GOOGLE_API_KEY"] = "AIzaSyBefsx0ZW8GvGi_yZnsynC3Q7HGi4n3THc"

# Initialize Gemini LLM
llm = LLM(model="gemini/gemini-2.0-flash",temperature=0.7)

# Define your agents
researcher = Agent(
    role='Senior Research Analyst',
    goal='Uncover groundbreaking technologies and trends',
    backstory="""You're an expert researcher known for thorough analysis 
    and identifying key insights from complex information.""",
    verbose=True,
    llm=llm,
    allow_delegation=False
)

writer = Agent(
    role='Content Strategist',
    goal='Create engaging content based on research',
    backstory="""You're a renowned content creator who transforms complex 
    information into compelling narratives for various audiences.""",
    verbose=True,
    llm=llm,
    allow_delegation=False
)

# Define tasks
research_task = Task(
    description="""Investigate the latest advancements in AI for 2024.
    Identify key trends, technologies, and potential impacts.""",
    expected_output="A bulleted list report of the 5 most important AI advancements with brief explanations.",
    agent=researcher
)

write_task = Task(
    description="""Using the research provided, create a blog post about AI advancements.
    The post should be engaging, informative, and accessible to a general audience.""",
    expected_output="A well-written 500-word blog post formatted in markdown.",
    agent=writer
)

# Create crew
crew = Crew(
    agents=[researcher, writer],
    tasks=[research_task, write_task],
    verbose=True
)

# Execute tasks
result = crew.kickoff()

print("## Result:")
print(result)