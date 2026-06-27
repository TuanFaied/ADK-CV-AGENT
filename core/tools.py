from io import BytesIO
from zipfile import ZipFile
import requests
from bs4 import BeautifulSoup
import re
from typing import Dict

def search_overleaf_template(query: str, max_results: int) -> dict:
    """Searches Overleaf for CV templates and returns LaTeX code for the best match.
    
    Args:
        query: Search terms (e.g. "MTeck's Resume", "RenderCV EngineeringResumes Theme")
        max_results: Maximum number of templates to return.
        
    Returns:
        Dictionary with template names as keys and LaTeX code as values.
    """
    try:
        # 1. Search Overleaf templates
        search_url = f"https://www.overleaf.com/latex/templates/search?q={query}"
        response = requests.get(search_url, timeout=10)
        response.raise_for_status()
        
        # 2. Parse search results
        soup = BeautifulSoup(response.text, 'html.parser')
        template_cards = soup.select('.card-grid .card')[:max_results]
        
        templates = {}
        for card in template_cards:
            # Extract template details
            title = card.select_one('.card-title').text.strip()
            template_url = "https://www.overleaf.com" + card.select_one('a')['href']
            
            # 3. Fetch template content
            template_id = re.search(r'/templates/([^/]+)', template_url).group(1)
            download_url = f"https://www.overleaf.com/templates/{template_id}/zip"
            template_response = requests.get(download_url, timeout=15)
            
            # 4. Extract main .tex file
            with ZipFile(BytesIO(template_response.content)) as zip_file:
                for file in zip_file.namelist():
                    if file.endswith('.tex'):
                        templates[title] = zip_file.read(file).decode('utf-8')
                        break
                        
        return templates
        
    except Exception as e:
        return {"error": f"Failed to retrieve templates: {str(e)}"}


def get_local_template(template_name: str) -> str:
    """Retrieves LaTeX code from local CV templates based on template name.
    
    Args:
        template_name: Name of the template directory (e.g., "mteck_resume")
        
    Returns:
        Full LaTeX code from the template's main.tex file.
    """
    # Map template names to directory paths
    TEMPLATE_PATHS = {
        "mteck_resume": "templates/mteck_resume/main.tex",
        "rendercv_engineering": "templates/rendercv_engineering/main.tex",
        "rendercv_sb2nov": "templates/rendercv_sb2nov/main.tex",
        "autocv": "templates/autocv/main.tex",
        "template1": "templates/template1/main.tex",
        "rendercv_classic": "templates/rendercv_classic/main.tex",
    }
    
    try:
        file_path = TEMPLATE_PATHS.get(template_name)
        if not file_path:
            return f"Template '{template_name}' not found. Available templates: {', '.join(TEMPLATE_PATHS.keys())}"
        
        with open(file_path, 'r', encoding='utf-8') as f:
            return f.read()
            
    except Exception as e:
        return f"Error retrieving template: {str(e)}"
