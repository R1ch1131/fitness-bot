FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=7860 \
    HOME=/home/user \
    PATH="/home/user/.local/bin:$PATH"

# Hugging Face Spaces runs containers as non-root uid 1000
RUN useradd -m -u 1000 user

WORKDIR /app

# Install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# Copy backend code and static fonts/widgets (frontend/mobile excluded via .dockerignore)
COPY --chown=user:user *.py ./
COPY --chown=user:user assets ./assets
COPY --chown=user:user integrations/scriptable ./integrations/scriptable

RUN mkdir -p /app/data && chown -R user:user /app

USER user

EXPOSE 7860

CMD ["python", "bot.py"]
