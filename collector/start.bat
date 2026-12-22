@echo off
setlocal DisableDelayedExpansion
if not exist "%~dp0yushang_supervisor.py" goto yushang_missing_files
set "YUSHANG_PROBE=import sys, sqlite3, ssl; sys.exit(not (sys.version_info.major == 3 and sys.version_info >= (3, 10)))"

py -3 -I -S -B -c "%YUSHANG_PROBE%" >nul 2>&1
if not errorlevel 1 goto yushang_py
python -I -S -B -c "%YUSHANG_PROBE%" >nul 2>&1
if not errorlevel 1 goto yushang_python
python3 -I -S -B -c "%YUSHANG_PROBE%" >nul 2>&1
if not errorlevel 1 goto yushang_python3
echo Antitone: Python 3.10 or later with SQLite and SSL is required. Install Python 3 and add it to PATH. 1>&2
pause
exit /b 1

:yushang_py
py -3 -I -S -B -X utf8 "%~dp0yushang_supervisor.py" %*
goto yushang_exit

:yushang_python
python -I -S -B -X utf8 "%~dp0yushang_supervisor.py" %*
goto yushang_exit

:yushang_python3
python3 -I -S -B -X utf8 "%~dp0yushang_supervisor.py" %*
goto yushang_exit

:yushang_missing_files
echo Antitone: yushang_supervisor.py is missing. Extract the entire collector package together. 1>&2
pause
exit /b 1

:yushang_exit
set "YUSHANG_RESULT=%ERRORLEVEL%"
if not "%YUSHANG_RESULT%"=="0" pause
exit /b %YUSHANG_RESULT%
