from flask import Flask, jsonify, request
import re
import subprocess

app = Flask(__name__)
MEMORY_PATH = "/path/to/legacy-workspace/MEMORY.md"
COMMANDS = ["mola", "devam", "bitir", "hgb"]
STATES = ["in_session", "on_break", "hgb", "ara", "idle", "day_closed"]

@app.route('/status')
def status():
    try:
        with open(MEMORY_PATH, 'r') as f:
            content = f.read()
        match = re.search(r'- session_durumu: (.+)', content)
        durum = match.group(1).strip() if match else "idle"
        return jsonify({"session_durumu": durum})
    except:
        return jsonify({"session_durumu": "idle"})

@app.route('/state')
def state():
    action = request.args.get('action', '')
    if action not in ['in_session', 'on_break', 'hgb', 'ara', 'devam', 'idle']:
        return jsonify({"ok": False, "error": "unknown action"}), 400
    try:
        result = subprocess.run(
            ['/path/to/forcer_state.sh', action],
            capture_output=True, text=True
        )
        return jsonify({"ok": True, "action": action})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500

@app.route('/command')
def command():
    cmd = request.args.get('cmd', '')
    if cmd not in COMMANDS:
        return jsonify({"ok": False, "error": "unknown command"}), 400
    try:
        import socket as sock
        s = sock.socket(sock.AF_UNIX, sock.SOCK_STREAM)
        s.connect('/path/to/telegram_daemon.sock')
        s.send(cmd.encode())
        s.recv(100)
        s.close()
        return jsonify({"ok": True, "cmd": cmd})
    except Exception as e:
        return jsonify({"ok": False, "error": str(e)}), 500

if __name__ == '__main__':
    app.run(host='127.0.0.1', port=5000)
