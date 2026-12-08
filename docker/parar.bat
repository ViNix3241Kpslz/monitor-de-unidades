@echo off
setlocal
cd /d "%~dp0.."
echo Parando o container (o banco no volume e preservado)...
docker compose down
pause
