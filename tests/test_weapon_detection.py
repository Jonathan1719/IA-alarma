import unittest

from weapon_detector import (
    WEAPON_LABELS,
    WEAPON_PROMPTS,
    serialize_detections,
)


class WeaponDetectionTests(unittest.TestCase):
    def test_prompts_cover_requested_weapon_names(self):
        self.assertEqual(
            [WEAPON_LABELS[prompt] for prompt in WEAPON_PROMPTS],
            ["Pistola", "Rifle", "Escopeta", "Cuchillo", "Machete", "Espada", "Katana", "Hacha"],
        )

    def test_serializes_labels_and_clips_boxes_to_frame(self):
        detections = serialize_detections(
            [[-5, 20, 700, 500]],
            [0.73456],
            [WEAPON_PROMPTS[0]],
            640,
            360,
        )

        self.assertEqual(detections, [{
            "label": "Pistola",
            "score": 0.7346,
            "box": {"left": 0.0, "top": 20.0, "right": 640.0, "bottom": 360.0},
        }])

    def test_omits_labels_outside_the_requested_prompt_list(self):
        detections = serialize_detections(
            [[1, 2, 10, 12]],
            [0.9],
            ["a photo of a person"],
            640,
            360,
        )

        self.assertEqual(detections, [])

    def test_limits_results_and_orders_them_by_score(self):
        boxes = [[index, 0, index + 10, 10] for index in range(15)]
        scores = [index / 100 for index in range(15)]
        labels = [WEAPON_PROMPTS[0]] * len(boxes)

        detections = serialize_detections(boxes, scores, labels, 640, 360)

        self.assertEqual(len(detections), 12)
        self.assertEqual(
            [detection["score"] for detection in detections],
            sorted((round(score, 4) for score in scores), reverse=True)[:12],
        )

if __name__ == "__main__":
    unittest.main()
