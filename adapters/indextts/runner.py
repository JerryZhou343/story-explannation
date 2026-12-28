import argparse
import inspect
import json
import os
import subprocess
import sys
from pathlib import Path


def supported_kwargs(callable_obj, desired):
    signature = inspect.signature(callable_obj)
    if any(param.kind == inspect.Parameter.VAR_KEYWORD for param in signature.parameters.values()):
        return desired
    return {key: value for key, value in desired.items() if key in signature.parameters}


def write_json_atomic(file_path, payload):
    target = Path(file_path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
    try:
        temp.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        os.replace(temp, target)
    finally:
        if temp.exists():
            temp.unlink()


def normalize_audio_loudness(output_path):
    temp = output_path.with_name(f".{output_path.name}.norm.wav")
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(output_path),
                "-af",
                "loudnorm=I=-16:TP=-1.5:LRA=11",
                "-ar",
                "44100",
                str(temp),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
        )
        os.replace(temp, output_path)
    except Exception as error:
        raise RuntimeError(f"failed to normalize generated audio loudness: {error}") from error
    finally:
        if temp.exists():
            temp.unlink()


def load_model(request):
    repo_path = request.get("repoPath")
    if repo_path:
        sys.path.insert(0, str(repo_path))
    if request.get("modelVersion") == "v1":
        from indextts.infer import IndexTTS
        cls = IndexTTS
    else:
        from indextts.infer_v2 import IndexTTS2
        cls = IndexTTS2
    desired = {
        "model_dir": request.get("modelDir"),
        "cfg_path": request.get("cfgPath"),
        "device": request.get("device"),
        "use_fp16": str(request.get("device", "")).startswith("cuda"),
    }
    kwargs = supported_kwargs(cls.__init__, desired)
    return cls(**kwargs)


def safe_segment_id(segment_id):
    return (
        isinstance(segment_id, str)
        and len(segment_id) > 0
        and segment_id not in {".", ".."}
        and "/" not in segment_id
        and "\\" not in segment_id
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True)
    parser.add_argument("--response", required=True)
    args = parser.parse_args()
    request = json.loads(Path(args.request).read_text(encoding="utf-8"))
    requested_segments = request.get("segments")
    if not isinstance(requested_segments, list):
        raise RuntimeError("request segments must be a list")
    response = {"version": 1, "segments": []}

    if str(request.get("device", "")).startswith("cpu"):
        os.environ["CUDA_VISIBLE_DEVICES"] = ""

    try:
        model = load_model(request)
        reference = request.get("referenceAudio")
        if not reference:
            raise RuntimeError("referenceAudio is required for IndexTTS")
        output_dir_value = request.get("outputDir")
        if not output_dir_value:
            raise RuntimeError("outputDir is required for IndexTTS")
        output_dir = Path(output_dir_value)
        output_dir.mkdir(parents=True, exist_ok=True)

        for segment in requested_segments:
            segment_id = segment.get("id") if isinstance(segment, dict) else None
            if not safe_segment_id(segment_id):
                response["segments"].append({
                    "id": str(segment_id or ""),
                    "path": "",
                    "status": "failed",
                    "error": "invalid segment id for output filename",
                })
                continue
            output_path = output_dir / f"{segment_id}.wav"
            try:
                text = segment.get("text")
                if not isinstance(text, str) or not text:
                    raise RuntimeError("segment text is required")
                infer_kwargs = supported_kwargs(model.infer, {
                    "spk_audio_prompt": reference,
                    "text": text,
                    "output_path": str(output_path),
                    "verbose": False,
                    "num_beams": 1,
                })
                model.infer(**infer_kwargs)
                if not output_path.is_file() or output_path.stat().st_size == 0:
                    raise RuntimeError("IndexTTS did not create a non-empty audio file")
                normalize_audio_loudness(output_path)
                response["segments"].append({
                    "id": segment_id,
                    "path": str(output_path),
                    "status": "ok",
                    "error": None,
                })
            except Exception as error:
                response["segments"].append({
                    "id": segment_id,
                    "path": str(output_path),
                    "status": "failed",
                    "error": str(error),
                })
    except Exception as error:
        for segment in requested_segments:
            segment_id = segment.get("id") if isinstance(segment, dict) else ""
            response["segments"].append({
                "id": str(segment_id or ""),
                "path": "",
                "status": "failed",
                "error": str(error),
            })

    write_json_atomic(args.response, response)


if __name__ == "__main__":
    main()
