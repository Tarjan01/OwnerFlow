# Browser appearance preference

- Appearance is a browser-local UI preference exposed in System Settings, with `System`, `Light`, and `Dark` choices. `System` follows the operating system preference. It is not a Coordinator runtime setting and is not synchronized through the backend.
- Dark colors preserve HSL hue and saturation and use inverted HSL lightness `L' = 100% - L`. Pure black and white exchange, and near-gray colors use the same transform.
- Keep panel, message and diff backgrounds distinguishable from the page in both themes. Adjust the light palette and derive the dark backgrounds from the same HSL rule.
