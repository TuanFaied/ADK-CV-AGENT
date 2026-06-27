import os

class Config:
    def __init__(self):
        self.templates = ["rendercv_engineering","rendercv_sb2nov","mteck_resume","autocv","template1"]

    @property
    def default_inputs(self):
        return{
            "design_prefs":{
                "color_scheme":"blue",
                "columns":2
            }
            
        }

config=Config()