"""Live End-to-End verification script against running FrameSeal server."""

import sys
import time
from pathlib import Path
import cv2
import numpy as np
import httpx

SERVER_URL = "http://127.0.0.1:8000"

def make_video(dest: Path, frames: int = 30) -> Path:
    writer = cv2.VideoWriter(str(dest), cv2.VideoWriter_fourcc(*"MJPG"), 10.0, (320, 240))
    for i in range(frames):
        img = np.zeros((240, 320, 3), dtype=np.uint8)
        img[:, :] = (30 + (i * 4) % 80, 50, 80)
        cv2.putText(img, f"LIVE FS #{i+1:02d}", (20, 50), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2)
        writer.write(img)
    writer.release()
    return dest

def wait_job(client: httpx.Client, job_id: str, timeout: float = 15.0):
    t0 = time.time()
    while time.time() - t0 < timeout:
        r = client.get(f"{SERVER_URL}/api/videos/jobs/{job_id}").json()
        if r.get("status") in ("COMPLETED", "ERROR", "CANCELLED"):
            return r
        time.sleep(0.05)
    raise TimeoutError(f"Job {job_id} timed out")

def main():
    with httpx.Client(timeout=10.0) as client:
        print("Connecting to FrameSeal server at", SERVER_URL)
        h = client.get(f"{SERVER_URL}/api/health").json()
        assert h["status"] == "ok"
        print("Server health OK:", h["product"], "by", h["team"])

        tmp_dir = Path("C:/VideoIntegrity/VideoIntegrity/tests/tmp_live")
        tmp_dir.mkdir(parents=True, exist_ok=True)
        video_path = make_video(tmp_dir / "live_sample.avi", frames=25)

        # 1. Upload video
        with open(video_path, "rb") as f:
            up = client.post(f"{SERVER_URL}/api/videos/upload", files={"file": ("live_sample.avi", f, "video/x-msvideo")}).json()
        upload_id = up["upload_id"]
        print(f"[1] Video uploaded: upload_id={upload_id}, size={up['file_size_bytes']} bytes, stage={up['stage']}")

        # 2. Inspect unreferenced
        insp = client.post(f"{SERVER_URL}/api/videos/{upload_id}/analyze", json={"mode": "inspect_unreferenced", "extract_fps": 5.0, "max_frames": 20}).json()
        job_insp = wait_job(client, insp["job_id"])
        assert job_insp["result"]["verdict"] == "AUTHENTICITY_UNVERIFIED"
        print("[2] Inspect Unreferenced:", job_insp["result"]["verdict"], "(Correctly never authentic without trusted baseline)")

        # 3. Create baseline
        base = client.post(f"{SERVER_URL}/api/videos/{upload_id}/analyze", json={"mode": "create_baseline", "extract_fps": 5.0, "max_frames": 20, "reset_existing": True}).json()
        job_base = wait_job(client, base["job_id"])
        assert job_base["result"]["verdict"] == "INTEGRITY_VERIFIED"
        ref_id = job_base["result"]["reference_id"]
        print(f"[3] Create Baseline: {job_base['result']['verdict']}, reference_id={ref_id}, total_frames={job_base['result']['total_frames']}")

        # 4. Re-verify against reference
        ver = client.post(f"{SERVER_URL}/api/videos/{upload_id}/analyze", json={"mode": "verify_reference", "reference_id": ref_id}).json()
        job_ver = wait_job(client, ver["job_id"])
        assert job_ver["result"]["verdict"] == "INTEGRITY_VERIFIED"
        assert job_ver["result"]["verified_frames"] == job_ver["result"]["total_frames"]
        print(f"[4] Verify Against Baseline: {job_ver['result']['verdict']} (100% match across all frames)")

        # 5. Tamper simulation: erase_object on frame 3
        tamper = client.post(f"{SERVER_URL}/api/tamper/simulate", json={"tamper_type": "erase_object", "target_frame_id": 3}).json()
        assert tamper["verification"]["is_valid"] is False
        assert tamper["verification"]["first_compromised_frame_id"] == 3
        print(f"[5] Tamper Simulation: TAMPER DETECTED, first affected frame={tamper['verification']['first_compromised_frame_id']}")

        # 6. Reset simulation
        reset = client.post(f"{SERVER_URL}/api/tamper/reset", json={"clear_all": False}).json()
        assert reset["integrity_status"] == "INTACT"
        print(f"[6] Tamper Reset: {reset['integrity_status']} (Original vault data strictly preserved)")

        print("\nALL LIVE E2E CHECKS PASSED SUCCESSFULLY!")

if __name__ == "__main__":
    main()
