// Only static, public language exercises are supported. No question, transcript, or account enters the request.
const lessons = {
    interest: "Explain in Marathi the difference between an interest payment and principal repayment.",
    correction: "Explain in Marathi how a receipt correction differs from an interest waiver.",
};
export class LanguageHelp {
    #key = "";
    #request;
    #starts = [];
    save(key) {
        this.clear();
        if (!/^[a-zA-Z0-9_-]{8,160}$/.test(key))
            throw new Error("Key");
        this.#key = key;
    }
    cancel() {
        this.#request?.abort();
        this.#request = undefined;
    }
    clear() {
        this.cancel();
        this.#key = "";
    }
    async ask(topic, consent, live, transport = fetch) {
        if (!live() || !this.#key || consent !== true || !Object.hasOwn(lessons, topic))
            throw new Error("Consent");
        if (typeof navigator !== "undefined" && navigator.onLine === false)
            throw new Error("Offline");
        this.#starts = this.#starts.filter((t) => Date.now() - t < 60000);
        if (this.#starts.length >= 10)
            throw new Error("Quota");
        this.#starts.push(Date.now());
        this.cancel();
        const ctrl = (this.#request = new AbortController());
        const timer = setTimeout(() => ctrl.abort(), 15000);
        const check = () => {
            if (!live() || ctrl.signal.aborted || this.#request !== ctrl)
                throw new Error("Cancelled");
        };
        try {
            const res = await transport("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", {
                method: "POST",
                signal: ctrl.signal,
                credentials: "omit",
                referrerPolicy: "no-referrer",
                redirect: "error",
                headers: { "x-goog-api-key": this.#key, "Content-Type": "application/json" },
                body: JSON.stringify({
                    contents: [{ parts: [{ text: lessons[topic] }] }],
                    generationConfig: {
                        temperature: 0,
                        maxOutputTokens: 512,
                        responseMimeType: "application/json",
                        responseSchema: {
                            type: "OBJECT",
                            properties: { explanation: { type: "STRING" } },
                            required: ["explanation"],
                        },
                    },
                }),
            });
            check();
            if (!res.ok)
                throw new Error(res.status === 429 ? "Quota" : [401, 403].includes(res.status) ? "Key" : "Provider");
            const body = await res.json();
            check();
            const text = body?.candidates?.[0]?.content?.parts?.[0]?.text;
            if (typeof text !== "string" || text.length > 3000)
                throw new Error("Schema");
            const answer = JSON.parse(text);
            if (!answer ||
                Object.keys(answer).length !== 1 ||
                typeof answer.explanation !== "string" ||
                !answer.explanation.trim() ||
                answer.explanation.length > 1200 ||
                /[<>]|https?:/i.test(answer.explanation))
                throw new Error("Schema");
            return answer.explanation;
        }
        finally {
            clearTimeout(timer);
            if (this.#request === ctrl)
                this.#request = undefined;
        }
    }
}
