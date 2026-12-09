
from fastapi import FastAPI

app = FastAPI(
    title="VeriClaim AI Engine",
    description="Local multimodal insurance intelligence",
    version="0.1.0",
)


@app.get("/")
def root():
    return {"message": "Welcome to VeriClaim AI Engine"}


@app.get("/health")
def health():
    return {
        "service": "vericlaim-ai-engine",
        "status": "healthy"
    }
