
const FILTERS = {
    looks_maxxing: "Give the person a sharp sculpted jawline and pronounced cheekbones.",
    influencer: "Add exaggerated glossy lips.",
    toothless: "Create a funny toothless smile.",
    bowling_ball: "Make the person completely bald.",
    blonde_bleached: "Give the person short platinum blonde hair.",
    beard: "Add a realistic thick beard.",
    bob_cut: "Give the person a short bob haircut.",
    okay_wig: "Add a funny bright yellow bob wig."
};

module.exports = async function handler(req, res) {
    if (req.method !== "POST") {
        return res.status(405).json({ error: "POST only" });
    }

    const secret = process.env.FILTER_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) {
        return res.status(401).json({ error: "Unauthorized" });
    }

    try {
        const { image, filter } = req.body || {};

        if (!image || !Object.hasOwn(FILTERS, filter)) {
            return res.status(400).json({ error: "Invalid input" });
        }

        const buffer = Buffer.from(
            image.replace(/^data:image\/[^;]+;base64,/, ""),
            "base64"
        );

        const form = new FormData();

        form.append("prompt", FILTERS[filter] +
            " Preserve identity, pose, lighting and original background.");

        form.append("input_image_0", new Blob([buffer]), "photo.jpg");
        form.append("width", "512");
        form.append("height", "512");

        const account = process.env.CLOUDFLARE_ACCOUNT_ID;
        const token = process.env.CLOUDFLARE_API_TOKEN;

        const response = await fetch(
            `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/black-forest-labs/flux-2-klein-4b`,
            {
                method: "POST",
                headers: {
                    Authorization: `Bearer ${token}`
                },
                body: form
            }
        );

        const result = await response.json();
        return res.status(response.status).json(result);

    } catch (error) {
        return res.status(500).json({
            error: error.message
        });
    }
};
