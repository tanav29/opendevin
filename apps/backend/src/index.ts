import { createApp } from "./application.js";

const app = createApp();

if (!process.env.VERCEL) {
  const port = Number(process.env.PORT || 3001);
  app.listen(port, (error) => {
    if (error) throw error;
    console.log(`API listening on http://localhost:${port}`);
  });
}

export default app;
