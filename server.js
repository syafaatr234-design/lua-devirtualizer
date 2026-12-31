const express = require('express');
const multer = require('multer');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

const app = express();
const upload = multer({ dest: os.tmpdir() });

// Health check untuk Railway
app.get('/', (req, res) => {
  res.json({ status: 'ok', service: 'lua-devirtualizer-api' });
});

// Endpoint utama: POST /deobfuscate
// Form-data: file (script .lua), mode (optional: "deob" | "inspect" | "html")
app.post('/deobfuscate', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded. Use form-data field "file".' });
  }

  const mode = req.body.mode || 'deob';
  const inputPath = req.file.path;
  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deob-out-'));
  const outputPath = path.join(outputDir, 'result.lua');

  const args = [inputPath, '-o', outputPath];
  if (mode === 'inspect') args.push('--inspect');
  if (mode === 'html') args.push('--html');

  execFile(
    'node',
    ['deob.js', ...args],
    { cwd: __dirname, maxBuffer: 1024 * 1024 * 50, timeout: 300000 },
    (err, stdout, stderr) => {
      // Bersihkan file sementara
      const cleanup = () => {
        try { fs.unlinkSync(inputPath); } catch {}
        try { fs.rmSync(outputDir, { recursive: true, force: true }); } catch {}
      };

      if (err) {
        cleanup();
        return res.status(500).json({
          error: 'Processing failed',
          stdout: stdout?.toString(),
          stderr: stderr?.toString(),
        });
      }

      let result = null;
      if (mode === 'deob' && fs.existsSync(outputPath)) {
        result = fs.readFileSync(outputPath, 'utf8');
      }

      cleanup();

      res.json({
        ok: true,
        mode,
        stdout: stdout?.toString(),
        stderr: stderr?.toString(),
        source: result,
      });
    }
  );
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
