# syntax=docker/dockerfile:1
# Image pinned by exact tag (no `latest`); manifest digest recorded
# 2026-12-05 from Docker Hub for audit, not pinned by digest (a typo'd
# digest would break CI; the tag is the pin, the digest is the record):
#   python:3.12-slim sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
#   (linux/amd64 image sha256:4a68d3169325c47e1bafbb86425220f03fbdff6f079a419e8d39407183288217)
# Single-stage image, runtime only: this service is plain Python source
# with no build step, so a build stage would be pointless. It already
# runs non-root (USER app, created below).
FROM python:3.12-slim AS runtime
WORKDIR /app
RUN addgroup --system app && adduser --system --ingroup app app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app
USER app
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
