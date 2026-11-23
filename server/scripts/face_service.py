"""
Standalone Face Recognition / Verification Microservice
Run this script to provide a local face embedding and verification API.
Usage:
    python server/scripts/face_service.py [--port 5001]
"""

import os
import sys
import json
import base64
import io
import argparse
from http.server import HTTPServer, BaseHTTPRequestHandler

try:
    from PIL import Image
    import numpy as np
    HAS_PIL = True
except ImportError:
    HAS_PIL = False

PORT = 5001

def decode_base64_image(data_str):
    if ',' in data_str:
        data_str = data_str.split(',', 1)[1]
    image_bytes = base64.b64decode(data_str)
    return Image.open(io.BytesIO(image_bytes)).convert('RGB')

def compute_lightweight_embedding(img):
    """
    Computes a normalized feature vector from a PIL image.
    Uses downscaled luminance and color spatial grid features.
    If insightface/facenet is installed, you can plug it in here.
    """
    img_resized = img.resize((32, 32), Image.Resampling.BILINEAR)
    arr = np.asarray(img_resized, dtype=np.float32) / 255.0
    # Flatten and normalize
    vec = arr.flatten()
    norm = np.linalg.norm(vec)
    if norm > 0:
        vec = vec / norm
    return vec.tolist()

def cosine_similarity(v1, v2):
    a = np.array(v1, dtype=np.float32)
    b = np.array(v2, dtype=np.float32)
    dot = np.dot(a, b)
    norm_a = np.linalg.norm(a)
    norm_b = np.linalg.norm(b)
    if norm_a == 0 or norm_b == 0:
        return 0.0
    return float(dot / (norm_a * norm_b))

class FaceServiceHandler(BaseHTTPRequestHandler):
    def _send_json(self, status, payload):
        data = json.dumps(payload).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()

    def do_GET(self):
        if self.path in ['/', '/health', '/api/face', '/api/face/health']:
            self._send_json(200, {
                "status": "online",
                "service": "Face Recognition & Embedding Service",
                "version": "1.0.0",
                "pil_available": HAS_PIL
            })
        else:
            self._send_json(404, {"error": "Not Found"})

    def do_POST(self):
        content_len = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(content_len).decode('utf-8')
        try:
            req_data = json.loads(body)
        except Exception:
            self._send_json(400, {"error": "Invalid JSON body"})
            return

        if self.path in ['/api/face/embed', '/embed']:
            image_data = req_data.get('image')
            if not image_data:
                self._send_json(400, {"error": "Missing 'image' parameter"})
                return
            try:
                img = decode_base64_image(image_data)
                emb = compute_lightweight_embedding(img)
                self._send_json(200, {"embedding": emb, "dim": len(emb)})
            except Exception as e:
                self._send_json(500, {"error": str(e)})

        elif self.path in ['/api/face/verify', '/api/face/match', '/verify', '/match']:
            img1_data = req_data.get('image1')
            img2_data = req_data.get('image2')
            if not img1_data or not img2_data:
                self._send_json(400, {"error": "Missing 'image1' or 'image2' parameter"})
                return
            try:
                img1 = decode_base64_image(img1_data)
                img2 = decode_base64_image(img2_data)
                emb1 = compute_lightweight_embedding(img1)
                emb2 = compute_lightweight_embedding(img2)
                sim = cosine_similarity(emb1, emb2)
                percent = round(max(0.0, min(100.0, sim * 100.0)), 1)
                self._send_json(200, {
                    "similarity": sim,
                    "percent": percent,
                    "match": percent >= 60.0
                })
            except Exception as e:
                self._send_json(500, {"error": str(e)})
        else:
            self._send_json(404, {"error": f"Endpoint {self.path} not found"})

def run_server(port=PORT):
    server_address = ('', port)
    httpd = HTTPServer(server_address, FaceServiceHandler)
    print(f"Face Recognition Service running on http://localhost:{port}")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Face Service.")
        httpd.server_close()

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=PORT, help='Port to listen on')
    args = parser.parse_args()
    run_server(args.port)
