const path = require("path");
const fs = require("fs");
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const fetch = require("node-fetch");
require("dotenv").config();

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Static files
app.use(express.static(path.join(__dirname, "..", "public")));

// Storage for uploaded files (kept in memory; we return base64 for preview)
const storage = multer.memoryStorage();
const upload = multer({ storage });

// Health
app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

// Upload endpoint - returns base64 string of the image
app.post("/api/upload", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: "No file uploaded" });
    }
    const base64 = `data:${req.file.mimetype};base64,${req.file.buffer.toString(
      "base64"
    )}`;
    res.json({ imageDataUrl: base64 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Upload failed" });
  }
});

// Helper to call Replicate for text-to-image or image-to-image editing
async function callReplicate(model, input) {
  const token = process.env.REPLICATE_API_TOKEN;
  if (!token) {
    throw new Error("Missing REPLICATE_API_TOKEN");
  }
  const resp = await fetch("https://api.replicate.com/v1/predictions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Token ${token}`,
    },
    body: JSON.stringify({
      version: model,
      input,
    }),
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`Replicate error: ${resp.status} ${text}`);
  }
  const data = await resp.json();
  // Poll for completion
  let status = data.status;
  let prediction = data;
  const predictionUrl = data.urls && data.urls.get;
  const maxWaitMs = 60_000;
  const start = Date.now();
  while (
    status !== "succeeded" &&
    status !== "failed" &&
    Date.now() - start < maxWaitMs
  ) {
    await new Promise((r) => setTimeout(r, 1500));
    const check = await fetch(predictionUrl, {
      headers: { Authorization: `Token ${token}` },
    });
    prediction = await check.json();
    status = prediction.status;
  }
  if (status !== "succeeded") {
    throw new Error(`Generation failed: ${status}`);
  }
  return prediction.output;
}

// POST /api/generate
// Accepts: { prompt: string } -> returns { imageUrl }
app.post("/api/generate", async (req, res) => {
  try {
    if (!process.env.REPLICATE_API_TOKEN) {
      return res.status(400).json({
        error:
          "Replicate not configured. Set REPLICATE_API_TOKEN in .env or use upload + text overlay only.",
      });
    }
    const { prompt } = req.body;
    if (!prompt) return res.status(400).json({ error: "Missing prompt" });

    // Using Stable Diffusion XL on Replicate
    const modelVersion =
      "e80976d13c94a942a7df53e2eaeb2c563d9c2e9886f96ca5284c36c0a6d1bf9b";
    const output = await callReplicate(modelVersion, {
      prompt,
      width: 1024,
      height: 1024,
    });
    // output is typically an array of URLs
    const imageUrl = Array.isArray(output) ? output[0] : output;
    res.json({ imageUrl });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || "Generation failed" });
  }
});

// POST /api/edit
// Accepts: { prompt: string, imageDataUrl?: string }
// If image provided, performs image-to-image edit, else falls back to text-to-image
app.post("/api/edit", async (req, res) => {
  try {
    if (!process.env.REPLICATE_API_TOKEN) {
      return res.status(400).json({
        error:
          "Replicate not configured. Set REPLICATE_API_TOKEN in .env or use upload + text overlay only.",
      });
    }
    const { prompt, imageDataUrl } = req.body;
    if (!prompt) return res.status(400).json({ error: "Missing prompt" });

    // For simplicity, use SDXL image-to-image capable version
    const modelVersion =
      "e80976d13c94a942a7df53e2eaeb2c563d9c2e9886f96ca5284c36c0a6d1bf9b";

    const input = { prompt, width: 1024, height: 1024 };
    if (imageDataUrl) {
      input.image = imageDataUrl; // Replicate supports data URLs for some models
      input.prompt_strength = 0.7;
    }
    const output = await callReplicate(modelVersion, input);
    const imageUrl = Array.isArray(output) ? output[0] : output;
    res.json({ imageUrl });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || "Edit failed" });
  }
});

// Note: Static middleware serves index.html at '/'.

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
