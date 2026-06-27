FROM python:3.11-slim

RUN apt-get update && apt-get install -y \
    && apt-get clean

WORKDIR /app

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

ENV SAFE_TEMP_ROOT="/latex_temp"
RUN mkdir -p /latex_temp

EXPOSE 8000

CMD ["uvicorn", "api.main:app", "--host", "0.0.0.0", "--port", "8000"]
