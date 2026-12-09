FROM python:3.12-slim-bookworm

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY apps/python-document-translator/requirements.txt /tmp/requirements.txt
RUN pip install --no-cache-dir -r /tmp/requirements.txt

COPY apps/python-document-translator/app /app/app

USER nobody

EXPOSE 4200

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4200"]
