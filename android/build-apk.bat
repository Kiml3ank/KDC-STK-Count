@echo off
rem Builds the KDC STK Count APK with the tools in D:\android-build and copies it to "..\KDC STK Count.apk"
cd /d "%~dp0"
set JAVA_HOME=D:\android-build\jdk-17.0.21.1+2
set GRADLE_USER_HOME=D:\android-build\gradle-home
call D:\android-build\gradle-8.7\bin\gradle.bat --no-daemon assembleDebug
if errorlevel 1 goto end
copy /y app\build\outputs\apk\debug\app-debug.apk "..\KDC STK Count.apk"
echo.
echo Done: "%~dp0..\KDC STK Count.apk"
:end
pause
