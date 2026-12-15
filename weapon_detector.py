import os
import threading
from io import BytesIO
from math import isfinite

MODEL_ID = "google/owlv2-base-patch16"
MODEL_REVISION = "2a1560802f8cf3c408fec9b809d705f56a2f7146"
MIN_SCORE = 0.4
MAX_FRAME_SIDE = 640
MAX_DETECTIONS = 12
WEAPON_PROMPTS = (
    "a photo of a handgun",
    "a photo of a rifle",
    "a photo of a shotgun",
    "a photo of a knife",
    "a photo of a machete",
    "a photo of a sword",
    "a photo of a katana sword",
    "a photo of an axe",
)
WEAPON_LABELS = {
    "a photo of a handgun": "Pistola",
    "a photo of a rifle": "Rifle",
    "a photo of a shotgun": "Escopeta",
    "a photo of a knife": "Cuchillo",
    "a photo of a machete": "Machete",
    "a photo of a sword": "Espada",
    "a photo of a katana sword": "Katana",
    "a photo of an axe": "Hacha",
}

_MODEL_LOCK = threading.Lock()
_MODEL_STATE = None


class WeaponDetectorUnavailable(RuntimeError):
    pass


def serialize_detections(boxes, scores, labels, width, height):
    if width <= 0 or height <= 0:
        raise ValueError("El tamaño del cuadro no es válido.")

    detections = []
    for raw_box, raw_score, prompt in zip(boxes, scores, labels):
        label = WEAPON_LABELS.get(prompt)
        if label is None:
            continue
        coordinates = [
            float(value)
            for value in (raw_box.tolist() if hasattr(raw_box, "tolist") else raw_box)
        ]
        score = float(raw_score.item() if hasattr(raw_score, "item") else raw_score)
        if len(coordinates) != 4 or not isfinite(score):
            continue
        left, top, right, bottom = coordinates
        if not all(isfinite(value) for value in coordinates):
            continue
        left = max(0.0, min(float(width), left))
        right = max(0.0, min(float(width), right))
        top = max(0.0, min(float(height), top))
        bottom = max(0.0, min(float(height), bottom))
        if right <= left or bottom <= top:
            continue
        detections.append({
            "label": label,
            "score": round(score, 4),
            "box": {
                "left": round(left, 2),
                "top": round(top, 2),
                "right": round(right, 2),
                "bottom": round(bottom, 2),
            },
        })
    detections.sort(key=lambda detection: detection["score"], reverse=True)
    return detections[:MAX_DETECTIONS]


def _load_model():
    global _MODEL_STATE
    if _MODEL_STATE is not None:
        return _MODEL_STATE

    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    try:
        import torch
        from huggingface_hub.errors import HfHubHTTPError
        from transformers import Owlv2ForObjectDetection, Owlv2Processor
    except ImportError as error:
        raise WeaponDetectorUnavailable(
            "Faltan dependencias. Instala requirements.txt para activar OWLv2."
        ) from error

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    try:
        processor = Owlv2Processor.from_pretrained(
            MODEL_ID,
            revision=MODEL_REVISION,
        )
        model = Owlv2ForObjectDetection.from_pretrained(
            MODEL_ID,
            revision=MODEL_REVISION,
            use_safetensors=True,
        )
        model.to(device)
        model.eval()
    except (HfHubHTTPError, OSError, RuntimeError, ValueError) as error:
        raise WeaponDetectorUnavailable(
            "No se pudo descargar o cargar OWLv2 localmente. Revisa internet en la primera ejecución y el espacio disponible."
        ) from error

    _MODEL_STATE = (torch, processor, model, device)
    return _MODEL_STATE


def detect_weapon_objects(jpeg_bytes):
    try:
        from PIL import Image
    except ImportError as error:
        raise WeaponDetectorUnavailable(
            "Falta Pillow. Instala requirements.txt para activar OWLv2."
        ) from error

    try:
        with Image.open(BytesIO(jpeg_bytes)) as source:
            if source.format != "JPEG":
                raise ValueError("El cuadro debe ser una imagen JPEG.")
            width, height = source.size
            if not width or not height or max(width, height) > MAX_FRAME_SIDE:
                raise ValueError("El cuadro debe tener como máximo 640 px por lado.")
            image = source.convert("RGB")
    except OSError as error:
        raise ValueError("La imagen JPEG enviada no es válida.") from error

    with _MODEL_LOCK:
        torch, processor, model, device = _load_model()
        inputs = processor(
            text=[list(WEAPON_PROMPTS)],
            images=image,
            return_tensors="pt",
        ).to(device)
        with torch.inference_mode():
            outputs = model(**inputs)
        target_sizes = torch.tensor([(height, width)])
        result = processor.post_process_grounded_object_detection(
            outputs=outputs,
            target_sizes=target_sizes,
            threshold=MIN_SCORE,
            text_labels=[list(WEAPON_PROMPTS)],
        )[0]
        return serialize_detections(
            result["boxes"],
            result["scores"],
            result["text_labels"],
            width,
            height,
        )
