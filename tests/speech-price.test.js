const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const appCode = fs.readFileSync(path.join(root, 'js', 'app.js'), 'utf8');
const versionJson = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8'));
const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

// 1. Version consistency checks
assert(appCode.includes(`VERSION: '${versionJson.version}`), `App.VERSION must match version.json (${versionJson.version})`);
assert(indexHtml.includes(`app.js?v=${versionJson.version}`), 'index.html app.js query string must match version.json');
assert(indexHtml.includes(`styles.css?v=${versionJson.version}`), 'index.html styles.css query string must match version.json');

// 2. Speech synthesis logic checks in source code
assert(appCode.includes('setupSpeechSynthesis:'), 'App must have setupSpeechSynthesis');
assert(!appCode.includes('if (isPosSellingView || isCartOpen || isPaymentOpen) return;'), 'POS selling view must NOT mute voice price reading');
assert(appCode.includes("App.speakPrice(10, true);"), 'setMediaAccess voicePrice must force test audio');
assert(appCode.includes('openStreamWithTimeout'), 'Camera must have timeout protection for POS devices');
assert(appCode.includes('Primary camera constraints failed or timed out'), 'Camera must have compatible fallback');

// 3. Behavioral test in simulated DOM/browser context
let spoken = [];
let cancelled = false;

class MockSpeechSynthesisUtterance {
    constructor(text) {
        this.text = text;
        this.lang = '';
        this.rate = 1;
        this.pitch = 1;
        this.volume = 1;
    }
}

const mockSynth = {
    paused: false,
    resume: () => { mockSynth.paused = false; },
    cancel: () => { cancelled = true; },
    getVoices: () => [{ lang: 'th-TH', name: 'Kanya' }],
    speak: (utterance) => {
        spoken.push(utterance.text);
    }
};

const domListeners = {};
const mockElements = {};

const mockDocument = {
    getElementById: (id) => mockElements[id] || null,
    querySelectorAll: () => [],
    addEventListener: (event, handler) => {
        domListeners[event] = domListeners[event] || [];
        domListeners[event].push(handler);
    },
    removeEventListener: () => {}
};

const mockSettings = {
    voicePriceSpeechEnabled: true,
    scannerPriceCheckMode: false
};

const mockDB = {
    getSettings: () => mockSettings,
    saveSettings: async (s) => Object.assign(mockSettings, s)
};

const context = {
    console,
    window: {
        speechSynthesis: mockSynth,
        SpeechSynthesisUtterance: MockSpeechSynthesisUtterance
    },
    document: mockDocument,
    SpeechSynthesisUtterance: MockSpeechSynthesisUtterance,
    Utils: {
        formatCurrency: (n) => String(n)
    },
    DB: mockDB,
    setTimeout: (fn, ms) => { fn(); return 1; },
    clearTimeout: () => {},
    App: null
};

vm.createContext(context);
vm.runInContext(appCode + '\n;globalThis.App = App;', context);
const App = context.App;

// Test POS view scanning speech
App.state = { currentView: 'pos', cart: [] };
spoken = [];
cancelled = false;
App.speakPrice(45);
assert.strictEqual(spoken.length, 1, 'speakPrice must speak in POS view');
assert.strictEqual(spoken[0], '45 บาท');
assert.strictEqual(cancelled, true, 'speechSynthesis.cancel must be called before speaking');

// Test muted setting
mockSettings.voicePriceSpeechEnabled = false;
spoken = [];
App.speakPrice(45);
assert.strictEqual(spoken.length, 0, 'speakPrice must not speak when voicePriceSpeechEnabled is false');

// Test payment modal suppression
mockSettings.voicePriceSpeechEnabled = true;
mockElements['payment-modal'] = { classList: { contains: (cls) => cls !== 'hidden' } }; // modal is visible
spoken = [];
App.speakPrice(45);
assert.strictEqual(spoken.length, 0, 'speakPrice must be suppressed during payment checkout unless forced');

// Test force parameter bypasses payment modal
App.speakPrice(10, true);
assert.strictEqual(spoken.length, 1, 'speakPrice with force=true must speak even during payment modal');
assert.strictEqual(spoken[0], '10 บาท');

// 4. Dedicated Voice Price Assistant Kiosk tests
App.state.products = [
    { id: 'p1', name: 'ไข่ไก่ เบอร์ 2', price: 150, unitLabel: 'แผง', stock: 10 },
    { id: 'p2', name: 'โค้ก กระป๋อง', price: 15, unitLabel: 'กระป๋อง', stock: 24 },
    { id: 's1', name: 'สบู่นกแก้ว สีเขียว', group: 'สบู่', price: 15, unitLabel: 'ก้อน', stock: 12 },
    { id: 's2', name: 'สบู่ลักส์ ชมพู', group: 'สบู่', price: 18, unitLabel: 'ก้อน', stock: 8 }
];
const matchedEgg = App.matchProductFromVoiceTranscript('พี่ครับ ไข่ไก่ เบอร์ 2 ราคาเท่าไหร่ครับ');
assert(matchedEgg && matchedEgg.id === 'p1', 'Voice Kiosk must match product name inside spoken question');

const matchedCoke = App.matchProductFromVoiceTranscript('เอา โค้ก กระป๋อง กี่บาท');
assert(matchedCoke && matchedCoke.id === 'p2', 'Voice Kiosk must match new product from natural speech');

const matchedSoaps = App.matchProductsFromVoiceTranscript('สบู่');
assert.strictEqual(matchedSoaps.length, 2, 'Spoken broad keyword/category like "สบู่" must return all matching products');

spoken = [];
mockSettings.voiceKioskSpeechMode = 'name_price';
App.speakVoiceKioskProduct(matchedEgg);
assert.strictEqual(spoken.length, 1);
assert(spoken[0].includes('ไข่ไก่ เบอร์ 2') && spoken[0].includes('150 บาท'), 'name_price mode must speak both name and price');

spoken = [];
mockSettings.voiceKioskSpeechMode = 'price_only';
App.speakVoiceKioskProduct(matchedCoke);
assert.strictEqual(spoken.length, 1);
assert.strictEqual(spoken[0], '15 บาท', 'price_only mode must speak only the price');

spoken = [];
mockSettings.voiceKioskSpeechMode = 'mute';
App.speakVoiceKioskProduct(matchedCoke);
assert.strictEqual(spoken.length, 0, 'mute mode must not speak');

console.log('speech-price.test.js passed');
