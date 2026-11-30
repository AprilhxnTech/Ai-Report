export const config = {
  api: {
    bodyParser: {
      sizeLimit: '12mb'
    }
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isOverloadedError = (status, message = '') => {
  const msg = String(message).toLowerCase();
  return (
    status === 429 ||
    status === 503 ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('unavailable') ||
    msg.includes('try again later')
  );
};

async function callInteractionsModel(apiKey, modelName, inputs) {
  const response = await fetch(
    'https://generativelanguage.googleapis.com/v1beta/interactions',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        model: modelName,
        input: inputs,
        store: false,
        generation_config: {
          thinking_level: 'low'
        }
      })
    }
  );

  const result = await response.json();
  return { response, result };
}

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

  if (verifyOnly) {
    return res.status(200).json({ ok: true });
  }

  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY belum diatur di Environment Variables Vercel.' });
  }

  if (!stirerImage && !line2Image) {
    return res.status(400).json({ error: 'Minimal unggah 1 foto laporan (Stirer atau Line 2A+2B).' });
  }

  const promptText = `Kamu adalah sistem ekstraksi data formulir teknis Top Glaze (tulisan tangan & cetak).
Ekstrak data dari gambar yang diberikan ke dalam JSON valid TANPA markdown backticks atau teks pembuka/penutup.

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

  const inputs = [{ type: 'text', text: promptText }];

  const appendImage = (dataUrl, label) => {
    if (!dataUrl || typeof dataUrl !== 'string') return;
    const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) {
      inputs.push({ type: 'text', text: label });
      inputs.push({
        type: 'image',
        data: match[2],
        mime_type: match[1]
      });
    }
  };

  appendImage(stirerImage, 'GAMBAR 1: LAPORAN STIRER');
  appendImage(line2Image, 'GAMBAR 2: LAPORAN RHEOLOGY LINE 2A & 2B');

  const modelsToTry = ['gemini-3.8-flash', 'gemini-3.8-flash-lite'];

  try {
    let lastErrorMessage = 'Gagal memproses gambar di Gemini API.';
    let lastStatus = 500;

    for (const modelName of modelsToTry) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const { response, result } = await callInteractionsModel(apiKey, modelName, inputs);

        if (response.ok) {
          const outputs = Array.isArray(result?.outputs) ? result.outputs : [];
          const textItem = [...outputs]
            .reverse()
            .find((item) => item?.type === 'text' && typeof item?.text === 'string');
          const rawText = textItem?.text || result?.output?.text || '{}';
          const cleanJson = rawText
            .replace(/^```json\s*/i, '')
            .replace(/```\s*$/i, '')
            .trim();

          const jsonMatch = cleanJson.match(/\{[\s\S]*\}/);
          const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : cleanJson);
          return res.status(200).json(parsed);
        }

        lastStatus = response.status;
        lastErrorMessage = result?.error?.message || lastErrorMessage;

        if (isOverloadedError(response.status, lastErrorMessage) && attempt < 2) {
          await sleep(1200 * (attempt + 1));
          continue;
        }
        break;
      }

      if (!isOverloadedError(lastStatus, lastErrorMessage)) {
        return res.status(lastStatus).json({ error: lastErrorMessage });
      }
    }

    return res.status(lastStatus || 503).json({ error: lastErrorMessage });
  } catch (err) {
    return res.status(500).json({ error: 'Terjadi kesalahan server saat membaca gambar: ' + err.message });
  }
}
