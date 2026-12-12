"""Serve Dead Drop over HTTPS on the local network so other devices can use the microphone.
Run from the project folder:  python3 tools/serve_https.py
Creates a self-signed certificate on first run (needs openssl, built into macOS)."""
import http.server, ssl, socket, subprocess, os
os.chdir(os.path.join(os.path.dirname(__file__), '..'))
if not (os.path.exists('cert.pem') and os.path.exists('key.pem')):
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem',
                    '-out', 'cert.pem', '-days', '7', '-subj', '/CN=deaddrop'], check=True, capture_output=True)
try:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('10.255.255.255', 1)); ip = s.getsockname()[0]; s.close()
except Exception:
    ip = 'YOUR-LAPTOP-IP'
srv = http.server.ThreadingHTTPServer(('0.0.0.0', 8443), http.server.SimpleHTTPRequestHandler)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain('cert.pem', 'key.pem')
srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
print(f'\n  This laptop:   https://localhost:8443/dist/dead_drop.html')
print(f'  Other devices: https://{ip}:8443/dist/dead_drop.html')
print('  The browser will warn about the certificate: choose Advanced / Show details, then proceed.\n  Ctrl+C to stop.\n')
srv.serve_forever()
