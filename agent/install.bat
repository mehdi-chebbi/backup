@echo off
:: NAS Backup Agent - Quick Installer
:: Double-click this file to install the agent as a Windows Service.
:: A UAC prompt will appear (admin privileges required for service installation).

echo ═════════════════════════════════════════
echo   NAS Backup Agent Installer
echo ═════════════════════════════════════════
echo.

:: Install the agent as a Windows service
backup-agent.exe install

echo.
echo Installation complete! The agent is now running as a service and will start on boot.
echo.
echo Check the dashboard to approve this device.
echo.
pause
