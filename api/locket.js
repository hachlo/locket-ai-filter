// Locket gọi bằng link: /api/locket?k=<base64url JSON {u: link ảnh, p: prompt của Locket, f: filter_id, t: thời gian, chữ ký HMAC}>
// Trả về ảnh đã chỉnh bằng Cloudflare Workers AI (flux-2-klein-4b). Không lưu gì.
// Biến môi trường: FILTER_SECRET, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN (thêm _2, _3... cho tài khoản Cloudflare khác)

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
const crypto = require("crypto");
const SUFFIX = " Preserve identity, pose, lighting and original background.";
const SIZE = Number(process.env.IMG_SIZE) || 512; // đổi bằng biến IMG_SIZE nếu muốn ảnh to hơn

function sniff(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg";
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png";
  return "image/webp";
}

// Giới hạn theo ngày (giờ VN) bằng Upstash Redis. Không đặt biến UPSTASH_* thì bỏ qua giới hạn.
// Biến tuỳ chọn: LIMIT_USER_DAY (mặc định 10 lượt/tài khoản/ngày), LIMIT_GLOBAL_DAY (mặc định 200 lượt/ngày toàn bộ)
async function bump(key) {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const tok = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !tok) return 0;
  const r = await fetch(url + "/pipeline", {
    method: "POST",
    headers: { Authorization: "Bearer " + tok },
    body: JSON.stringify([["INCR", key], ["EXPIRE", key, 172800]]),
  });
  const j = await r.json();
  return Number(j && j[0] && j[0].result) || 0;
}
function dayVN() { return new Date(Date.now() + 7 * 3600 * 1000).toISOString().slice(0, 10); }

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    // k = base64url(payload) + "." + hex(HMAC-SHA256(FILTER_SECRET, base64url(payload))); payload có t (ms) -> hết hạn sau 15 phút
    const secret = process.env.FILTER_SECRET;
    if (!secret) return res.status(500).send("error: server not configured");
    const k = String(req.query.k || "").replace(/\.jpg$/i, "");
    const [b, sig] = k.split(".");
    if (!b || !sig || b.length > 6000) return res.status(403).send("error: forbidden");
    const want = crypto.createHmac("sha256", secret).update(b).digest();
    const got = Buffer.from(sig, "hex");
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return res.status(403).send("error: forbidden");
    const p = JSON.parse(Buffer.from(b, "base64url").toString("utf8"));
    if (!p.t || Math.abs(Date.now() - Number(p.t)) > 15 * 60 * 1000) return res.status(403).send("error: expired");

    const iu = new URL(String(p.u || ""));
    if (iu.hostname !== "firebasestorage.googleapis.com") return res.status(400).send("error: bad host");
    iu.port = "";

    const f = String(p.f || "");
    const prompt = String(p.p || "").slice(0, 3000);
    if (!prompt) return res.status(400).send("error: no prompt");

    const day = dayVN();
    const uid = String(p.i || "unknown").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "unknown";
    const gLimit = Number(process.env.LIMIT_GLOBAL_DAY) || 200;
    const uLimit = Number(process.env.LIMIT_USER_DAY) || 10;
    // Tài khoản không giới hạn: biến UNLIMITED_UIDS (cách nhau bằng dấu phẩy, có thể là phần đầu của uid)
    const owners = String(process.env.UNLIMITED_UIDS || "").split(",").map((x) => x.trim()).filter(Boolean);
    const isOwner = owners.some((o) => uid.startsWith(o));
    if (!isOwner) {
    if ((await bump("ai:u:" + uid + ":" + day)) > uLimit) return res.status(429).send("error: user daily limit");
    if ((await bump("ai:g:" + day)) > gLimit) return res.status(429).send("error: global daily limit");
    }

    const pr = await fetch(iu.toString());
    if (!pr.ok) return res.status(502).send("error: photo " + pr.status);
    const photo = Buffer.from(await pr.arrayBuffer());
    if (photo.length > 12 * 1024 * 1024) return res.status(413).send("error: photo too large");

    // Nhiều tài khoản Cloudflare: CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_API_TOKEN, rồi _2, _3...
    // Thử lần lượt; tài khoản nào hết Neurons (hoặc lỗi) thì chuyển sang tài khoản kế tiếp.
    const accounts = [];
    for (let n = 1; n <= 5; n++) {
      const suf = n === 1 ? "" : "_" + n;
      const a = process.env["CLOUDFLARE_ACCOUNT_ID" + suf];
      const t = process.env["CLOUDFLARE_API_TOKEN" + suf];
      if (a && t) accounts.push({ a, t });
    }
    if (!accounts.length) return res.status(500).send("error: no cloudflare account");

    let b64 = null;
    let lastErr = "";
    for (const acc of accounts) {
      const form = new FormData(); // tạo lại cho mỗi lần thử
      form.append("prompt", prompt);
      form.append("input_image_0", new Blob([photo]), "photo.jpg");
      form.append("width", String(SIZE));
      form.append("height", String(SIZE));
      try {
        const cr = await fetch(
          `https://api.cloudflare.com/client/v4/accounts/${acc.a}/ai/run/@cf/black-forest-labs/${process.env.CF_MODEL || "flux-2-klein-4b"}`,
          { method: "POST", headers: { Authorization: `Bearer ${acc.t}` }, body: form }
        );
        const cj = await cr.json().catch(() => ({}));
        b64 = (cj.result && cj.result.image) || cj.image;
        if (cr.ok && b64) break;
        b64 = null;
        const m = (cj.errors && cj.errors[0] && cj.errors[0].message) || "no image";
        lastErr = "cloudflare " + cr.status + " " + String(m).slice(0, 200);
      } catch (e) {
        lastErr = "cloudflare " + e.message;
      }
    }
    if (!b64) return res.status(502).send("error: " + lastErr);
    const out = Buffer.from(b64, "base64");
    res.setHeader("Content-Type", sniff(out));
    res.status(200).send(out);
  } catch (e) {
    res.status(500).send("error: " + e.message);
  }
};
