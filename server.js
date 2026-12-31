const express = require('express');
const multer = require('multer');
const { execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');

const MODES = ['deob', 'inspect', 'html'];
const MAX_FILE_BYTES = Number(process.env.MAX_FILE_BYTES) || 5 * 1024 * 1024;
// One script can need several GB of memory, so only a few run at the same time.
const MAX_JOBS = Number(process.env.MAX_JOBS) || 2;
const TIMEOUT_S = Number(process.env.TIMEOUT_S) || 240;
const API_KEY = process.env.API_KEY;

const app = express();
const upload = multer({ dest: os.tmpdir(), limits: { fileSize: MAX_FILE_BYTES, files: 1, fields: 5 } });
let running = 0;

app.get('/', (req, res) => {
  res.json({
    status: 'ok',
    service: 'lua-devirtualizer-api',
    usage: 'POST /deobfuscate with form-data: file=<script.lua>, mode=deob|inspect|html',
  });
});

const sameKey = given => {
  const hash = text => crypto.createHash('sha256').update(text).digest();
  return crypto.timingSafeEqual(hash(given), hash(API_KEY));
};

// Checked before the upload is read. Without API_KEY the endpoint is open to everyone.
function guard(req, res, next) {
  if (API_KEY && !sameKey(req.get('x-api-key') || '')) return res.status(401).json({ error: 'Missing or wrong x-api-key header.' });
  if (running >= MAX_JOBS) return res.status(429).json({ error: 'Server is busy. Try again shortly.' });
  running++;
  res.once('close', () => { if (!req.jobStarted) running--; });
  next();
}

const readIfExists = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

// POST /deobfuscate
// Form-data: file (script .lua), mode (optional: "deob" | "inspect" | "html")
app.post('/deobfuscate', guard, upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded. Use form-data field "file".' });
  }

  const inputPath = req.file.path;
  const mode = req.body.mode || 'deob';
  if (!MODES.includes(mode)) {
    fs.rmSync(inputPath, { force: true });
    return res.status(400).json({ error: `Unknown mode. Use one of: ${MODES.join(', ')}.` });
  }

  const outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deob-out-'));
  const outputPath = path.join(outputDir, 'result.lua');
  const reportPath = path.join(outputDir, 'report.json');

  const args = [inputPath, '--report', reportPath, '--timeout', String(TIMEOUT_S)];
  if (mode === 'inspect') args.push('--inspect');
  else args.push('-o', outputPath);
  if (mode === 'html') args.push('--html');

  // The job keeps its slot until the process has ended, even if the client goes away.
  req.jobStarted = true;
  execFile(
    process.execPath,
    ['deob.js', ...args],
    // a little longer than the tool's own limit, so that it can still write what it has
    { cwd: __dirname, maxBuffer: 1024 * 1024 * 50, timeout: (TIMEOUT_S + 30) * 1000 },
    (err, stdout, stderr) => {
      running--;
      try {
        // deob.js exits with 1 for a partial result too, so the report decides what happened.
        const [report] = JSON.parse(readIfExists(reportPath) || '[]');
        if (!report || report.state === 'failed') {
          return res.status(report ? 422 : 500).json({
            error: report?.error || 'Processing failed',
            stdout,
            stderr,
          });
        }
        const { input, output, page, stack, ...details } = report;
        res.json({
          ok: !err,
          mode,
          state: report.state, // "ok" | "plain" | "incomplete"
          stdout,
          stderr,
          source: mode === 'inspect' ? null : readIfExists(outputPath),
          ...(mode === 'html' && { html: readIfExists(path.join(outputDir, 'result.html')) }),
          report: details,
        });
      } finally {
        fs.rmSync(inputPath, { force: true });
        fs.rmSync(outputDir, { recursive: true, force: true });
      }
    }
  );
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: err.message });
  }
  console.error(err);
  res.status(500).json({ error: 'Internal error' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
