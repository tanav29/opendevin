import express from "express";
import { config } from "./config.js";
import { createApp } from "./application.js";

const app = createApp(express());

if (!process.env.VERCEL) {
  app.listen(config.port, (error) => {
    if (error) throw error;
    console.log(`API listening on http://localhost:${config.port}`);
  });
}

export default app;
