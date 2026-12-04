// Locket gọi bằng link: /api/locket?k=<base64url JSON {u: link ảnh, p: prompt của Locket, f: filter_id, s: bí mật}>
// Trả về ảnh đã chỉnh bằng Cloudflare Workers AI (flux-2-klein-4b). Không lưu gì.
// Biến môi trường dùng chung với filter.js: FILTER_SECRET, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN

// Prompt ngắn riêng cho từng mẫu (nếu có thì ưu tiên). Mẫu nào không có ở đây sẽ dùng prompt Locket gửi.
const FILTERS = {
  looks_maxxing: "Give the person a sharp sculpted jawline and pronounced cheekbones.",
  influencer: "Add exaggerated glossy lips.",
  toothless: "Create a funny toothless smile.",
  bowling_ball: "Make the person completely bald.",
  blonde_bleached: "Give the person short platinum blonde hair.",
  beard: "Add a realistic thick beard.",
  bob_cut: "Give the person a short bob haircut.",
  okay_wig: "Add a funny bright yellow bob wig.",
};
const SUFFIX = " Preserve identity, pose, lighting and original background.";
const SIZE = Number(process.env.IMG_SIZE) || 512; // đổi bằng biến IMG_SIZE nếu muốn ảnh to hơn

function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  return "image/webp";
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const k = String(req.query.k || "").replace(/\.jpg$/i, "");
    const p = JSON.parse(Buffer.from(k, "base64url").toString("utf8"));
    const secret = process.env.FILTER_SECRET;
    if (!secret || p.s !== secret) return res.status(403).send("error: forbidden");

    const iu = new URL(String(p.u || ""));
    if (iu.hostname !== "firebasestorage.googleapis.com") return res.status(400).send("error: bad host");
    iu.port = "";

    const f = String(p.f || "");
    const prompt = Object.hasOwn(FILTERS, f) ? FILTERS[f] + SUFFIX : String(p.p || "").slice(0, 3000);
    if (!prompt) return res.status(400).send("error: no prompt");

    const pr = await fetch(iu.toString());
    if (!pr.ok) return res.status(502).send("error: photo " + pr.status);
    const photo = Buffer.from(await pr.arrayBuffer());

    const form = new FormData();
    form.append("prompt", prompt);
    form.append("input_image_0", new Blob([photo]), "photo.jpg");
    form.append("width", String(SIZE));
    form.append("height", String(SIZE));

    const account = process.env.CLOUDFLARE_ACCOUNT_ID;
    const token = process.env.CLOUDFLARE_API_TOKEN;
    const cr = await fetch(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/black-forest-labs/flux-2-klein-4b`,
      { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form }
    );
    const cj = await cr.json().catch(() => ({}));
    const b64 = (cj.result && cj.result.image) || cj.image;
    if (!cr.ok || !b64) {
      const m = (cj.errors && cj.errors[0] && cj.errors[0].message) || "no image";
      return res.status(502).send("error: cloudflare " + cr.status + " " + String(m).slice(0, 200));
    }
    const out = Buffer.from(b64, "base64");
    res.setHeader("Content-Type", sniff(out));
    res.status(200).send(out);
  } catch (e) {
    res.status(500).send("error: " + e.message);
  }
};
