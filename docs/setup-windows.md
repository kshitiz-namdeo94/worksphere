# Windows Setup (PowerShell)

Use PowerShell. Use `python`, not `python3`.

## Check tools
```powershell
node -v
python --version
git --version
docker --version
```

## Run — 3 PowerShell windows

Backend (:4000):
```powershell
cd backend
npm install
npm run dev
```

Analytics (:8000):
```powershell
cd analytics
python -m venv .venv
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.venv\Scripts\Activate.ps1
pip install -r requirements.txt
$env:SERVICE_API_KEY="dev-service-key"
uvicorn app.main:app --reload --port 8000
```

Frontend (:3000):
```powershell
cd frontend
npm install
npm run dev
```
Open http://localhost:3000
