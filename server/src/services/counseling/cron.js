import axios from 'axios';
import mongoose from 'mongoose';
import cron from 'node-cron';
import { getKcetNeetPool, getPucPool } from '../../config/examPgs.js';
import { runScraper } from './scraper.js';

let isScraping = false;

async function triggerScrapeSafe(source = 'Cron') {
  if (isScraping) {
    console.log(`[${source}] Previous KEA scrape still running, skipping.`);
    return;
  }
  console.log(`[${source}] Running KEA UGCET 2027 Scraper...`);
  isScraping = true;
  try {
    await runScraper();
  } catch (err) {
    console.error(`[${source}] Scraper job failed`, err);
  } finally {
    isScraping = false;
  }
}

async function keepAlivePulse() {
  try {
    if (mongoose.connection?.readyState === 1 && mongoose.connection?.db) {
      await mongoose.connection.db.admin().ping();
    }
  } catch (_) {}

  for (const pool of [getPucPool(), getKcetNeetPool()].filter(Boolean)) {
    try {
      await pool.query('SELECT 1');
    } catch (_) {}
  }

  const baseUrl =
    process.env.RENDER_EXTERNAL_URL ||
    process.env.PUBLIC_SERVER_URL ||
    `http://127.0.0.1:${process.env.PORT || 5000}`;
  try {
    await axios.get(`${baseUrl.replace(/\/+$/, '')}/api/ping`, { timeout: 8000 });
  } catch (_) {}
}

export function initCounsellingCron() {
  console.log('[Cron] Initializing KEA Counselling Scraper (ugcet2027) & Keep-Alive...');

  // Initial scrape shortly after server boot
  setTimeout(() => {
    triggerScrapeSafe('Boot');
  }, 8000);

  // Track KEA ugcet2027 every minute
  cron.schedule('* * * * *', () => {
    triggerScrapeSafe('Cron');
  });

  // Keep backend and databases warm every 4 minutes
  cron.schedule('*/4 * * * *', () => {
    keepAlivePulse();
  });
}
