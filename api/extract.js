export const config = {
  api: {
    bodyParser: {
      sizeLimit: '12mb'
    }
  }
};

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method tidak diizinkan.' });
  }

  const { pin, verifyOnly, stirerImage, line2Image } = req.body || {};
  const serverPin = process.env.APP_PIN || '1234';
  const apiKey = process.env.GEMINI_API_KEY;

  if (!pin || String(pin).trim() !== String(serverPin).trim()) {
    return res.status(401).json({ error: 'PIN akses salah. Hubungi admin tim.' });
  }

  // Endpoint verifikasi PIN cepat saat user login di awal
  if (verifyOnly) {
    return res.status(200).json({ ok: true });
  }

  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.' });
  }

  if (!stirerImage && !line2Image) {
    return res.status(400).json({ error: 'Minimal unggah 1 foto laporan (Stirer atau Line 2A+2B).' });
  }

  const prompt = `Kamu adalah sistem ekstraksi data formulir teknis Top Glaze (tulisan tangan & cetak).
Ekstrak data dari gambar yang diberikan ke dalam JSON valid TANPA markdown backticks.

Aturan ekstraksi:
1. Metadata formulir:
   - date: format YYYY-MM-DD (jika tertulis tahun 26, bulan 11, tanggal 29 -> "2026-11-29"). Kosongkan "" jika tidak terlihat.
   - group: huruf grup (misal "A", "B", "C") atau "-".
   - shift: angka/kode shift atau "-".
2. Foto Stirer (jika ada):
   - Ambil setiap tangki/stirer yang tercatat pada LINE 2 (misal Stirer no 2, Stirer no 3), kode material (misal ZN-P001), dan tiap baris pembacaannya:
     - density1, density2 (angka desimal)
     - flow1, flow2 (viscosity dalam detik, angka desimal)
3. Foto Laporan Penuh Line 2A + 2B (jika ada):
   - Pisahkan baris tabel sebelah kiri/atas untuk "line2A" dan tabel sebelah kanan/bawah untuk "line2B".
   - Setiap baris memiliki:
     - waterSpray (angka desimal, misal 1.7)
     - density (angka desimal, misal 189.8)
     - viscosity (angka desimal dari kolom Flow Rate / Viscosity, misal 31.11)
     - gramasiLuar (angka desimal kolom Luar/External)
     - gramasiTengah (angka desimal kolom Tengah/Middle)
     - gramasiDalam (angka desimal kolom Dalam/Internal)
   - Catatan penting: Angka tulisan tangan 1888 atau 1898 pada density biasanya 188.8 atau 189.8; angka 500 pada gramasi biasanya 50.0. Baca dengan teliti dan gunakan titik sebagai pemisah desimal.

Format JSON wajib:
{
  "meta": { "date": "", "group": "-", "shift": "-" },
  "stirers": [
    {
      "stirerNo": "2",
      "materialCode": "ZN-P001",
      "readings": [
        { "density1": 193.9, "density2": 191.4, "flow1": 68.79, "flow2": 41.30 }
      ]
    }
  ],
  "line2A": [
    { "waterSpray": 1.7, "density": 189.8, "viscosity": 31.11, "gramasiLuar": 52.6, "gramasiTengah": 52.1, "gramasiDalam": 52.3 }
  ],
  "line2B": [
    { "waterSpray": 1.4, "density": 190.0, "viscosity": 30.79, "gramasiLuar": 48.5, "gramasiTengah": 48.3, "gramasiDalam": 48.4 }
  ]
}`;

  const parts = [{ text: prompt }];

  const appendImage = (dataUrl, label) => {
    if (!dataUrl || typeof dataUrl !== 'string') return;
    const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) {
      parts.push({ text: label });
      parts.push({
        inline_data: {
          mime_type: match[1],
          data: match[2]
        }
      });
    }
  };

  appendImage(stirerImage, 'GAMBAR 1: LAPORAN STIRER');
  appendImage(line2Image, 'GAMBAR 2: LAPORAN RHEOLOGY LINE 2A & 2B');

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.1,
            responseMimeType: 'application/json'
          }
        })
      }
    );

    const result = await response.json();

    if (!response.ok) {
      const msg = result?.error?.message || 'Gagal memproses gambar di Gemini API.';
      return res.status(response.status).json({ error: msg });
    }

    const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const cleanJson = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    const parsed = JSON.parse(cleanJson);
    return res.status(200).json(parsed);
  } catch (err) {
    return res.status(500).json({ error: 'Terjadi kesalahan server saat membaca gambar: ' + err.message });
  }
}
