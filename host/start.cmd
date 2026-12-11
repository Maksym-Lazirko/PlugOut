@echo off
cd /d "%~dp0.."
node -e "const n=require('net');const s=n.connect(8124,'127.0.0.1');s.on('connect',()=>{s.destroy();process.exit(0)});s.on('error',()=>process.exit(1))" >nul 2>&1
if errorlevel 1 start "PlugOut helper" cmd /k "node host\server.js"
timeout /t 2 >nul
start "" "http://127.0.0.1:8124/"
