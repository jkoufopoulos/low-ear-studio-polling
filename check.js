const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const MARI_SERVICE_URL =
  'https://book.squareup.com/appointments/zbvzbuz25b9r6z/location/LRWQKZNKPXCD0/services/G4P4XW7RTRP7UZ6WESQANXUI';
// Dec 24 end-of-day in America/New_York (EST, UTC-5 in December).
const CUTOFF = new Date('2026-12-24T23:59:59-05:00');
const STATE_PATH = path.join(__dirname, 'state.json');

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
  } catch {
    return { alerted: false, lastEarliestLabel: null };
  }
}

function writeState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2) + '\n');
}

function parseEarliestDate(label) {
  const match = label.match(/No availability until \w+,\s*(\w+)\s+(\d{1,2})/);
  if (!match) return null;
  const [, month, day] = match;
  return new Date(`${month} ${day}, 2026 00:00:00-05:00`);
}

async function checkAvailability(page) {
  await page.goto(MARI_SERVICE_URL);
  await page.getByRole('listbox', { name: 'Options' }).getByRole('option').first().click();
  await page.getByRole('button', { name: 'Add' }).click();
  await page.getByRole('button', { name: 'Next' }).click();

  const noAvailLocator = page.getByText(/No availability until/);
  await Promise.race([
    noAvailLocator.first().waitFor({ state: 'visible', timeout: 20000 }).catch(() => {}),
    page.getByRole('heading', { name: /^Today,/ }).waitFor({ state: 'visible', timeout: 20000 }).catch(() => {}),
  ]);

  const count = await noAvailLocator.count();
  const noAvailabilityText = count > 0 ? await noAvailLocator.first().textContent() : null;

  if (!noAvailabilityText) {
    return { available: true, label: 'today or this week' };
  }

  const earliestDate = parseEarliestDate(noAvailabilityText.trim());
  if (earliestDate && earliestDate <= CUTOFF) {
    return { available: true, label: noAvailabilityText.trim() };
  }
  return { available: false, label: noAvailabilityText.trim() };
}

async function sendText(body) {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  const to = process.env.TWILIO_TO_NUMBER;
  const auth = Buffer.from(`${sid}:${token}`).toString('base64');

  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ To: to, From: from, Body: body }),
  });

  if (!res.ok) {
    throw new Error(`Twilio send failed: ${res.status} ${await res.text()}`);
  }
}

async function main() {
  if (Date.now() > CUTOFF.getTime()) {
    console.log('Past the Dec 24 cutoff, nothing to check.');
    return;
  }

  const browser = await chromium.launch();
  const page = await browser.newPage();
  let result;
  try {
    result = await checkAvailability(page);
  } finally {
    await browser.close();
  }

  console.log(JSON.stringify(result));

  const state = readState();

  if (result.available && !state.alerted) {
    await sendText('Mari at Low Ear Studio has an opening before Dec 24 - book now.');
    state.alerted = true;
    state.lastEarliestLabel = result.label;
    writeState(state);
    console.log('Alert sent.');
  } else if (!result.available && state.alerted) {
    state.alerted = false;
    state.lastEarliestLabel = null;
    writeState(state);
    console.log('Reset alert state.');
  } else {
    console.log('No state change.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
