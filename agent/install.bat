@echo off
:: NAS Backup Agent - Quick Installer
:: Right-click → Run as Administrator (or it will auto-prompt via UAC)

echo ═════════════════════════════════════════
echo   NAS Backup Agent Installer
echo ═════════════════════════════════════════
echo.

:: Install the agent (auto-start + register with dashboard)
backup-agent.exe --install --dashboard http://10.1.60.200:3001 --nas http://10.1.60.200:8080

echo.
echo Installation complete! The agent is now running and will start on boot.
echo.
echo Check the dashboard at http://10.1.60.200:3001 to approve this device.
echo.
pause
