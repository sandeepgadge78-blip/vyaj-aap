import { adjustContrast, stableJson } from "./background.js";
self.onmessage = ({ data }) => {
    if (data.pixels instanceof Uint8ClampedArray) {
        const pixels = adjustContrast(data.pixels);
        self.postMessage(pixels, { transfer: [pixels.buffer] });
    }
    else {
        self.postMessage(data.sorted ? stableJson(data.value) : JSON.stringify(data.value));
    }
};
