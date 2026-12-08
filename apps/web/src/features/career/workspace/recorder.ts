// Speaking an answer: recording in the browser (nothing leaves it here), the browser's own dictation and voice for
// when no connection offers speech models, and tidying the transcript.

export const MAX_SECONDS = 120;
const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
const WAV_HEADER_BYTES = 44;
const WAV_TARGET_SAMPLE_RATES = [16_000, 11_025, 8_000] as const;
const DIRECT_TRANSCRIBE_TYPES = ["audio/wav", "audio/mpeg", "audio/mp3", "audio/flac"];
const AUDIO_TYPES = ["audio/webm", "audio/mp4", "audio/mpeg", "audio/mp3", "audio/wav", "audio/ogg", "audio/flac"];
const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus", "audio/webm"];

export const canRecord = () => typeof MediaRecorder !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

/** A chosen file in a type transcription accepts, or null when it's empty, over 2 MB or another format. */
export function acceptAudioFile(file: File) {
	const raw = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
	const type =
		raw === "audio/x-m4a"
			? "audio/mp4"
			: raw === "audio/x-wav" || raw === "audio/wave"
				? "audio/wav"
				: raw === "audio/x-flac"
					? "audio/flac"
					: raw;
	if (!file.size || file.size > MAX_AUDIO_BYTES || !AUDIO_TYPES.includes(type)) return null;
	return type === file.type ? file : new File([file], file.name, { type });
}

/** Pick the highest standard speech sample rate whose mono 16-bit PCM WAV fits under `maxBytes`. */
export function selectWavSampleRate(durationSeconds: number, sourceSampleRate: number, maxBytes = MAX_AUDIO_BYTES) {
	const maxSamples = Math.max(1, Math.floor((maxBytes - WAV_HEADER_BYTES) / 2));
	const safeSource = Math.max(1, Math.round(sourceSampleRate));
	for (const rate of WAV_TARGET_SAMPLE_RATES) {
		const effectiveRate = Math.min(safeSource, rate);
		if (Math.ceil(durationSeconds * effectiveRate) <= maxSamples) return effectiveRate;
	}
	return Math.min(safeSource, WAV_TARGET_SAMPLE_RATES.at(-1) ?? 8_000);
}

/** Downmix multi-channel PCM float audio to mono and box-filter downsample to `targetSampleRate`. */
export function mixDownAndResampleMono(
	channels: readonly Float32Array[],
	sourceSampleRate: number,
	targetSampleRate: number,
) {
	const sourceLength = channels[0]?.length ?? 0;
	if (!sourceLength || sourceSampleRate <= 0 || targetSampleRate <= 0) return new Float32Array(0);
	const channelCount = channels.length;
	const mono = new Float32Array(sourceLength);
	for (let i = 0; i < sourceLength; i++) {
		let sum = 0;
		for (let ch = 0; ch < channelCount; ch++) sum += channels[ch]?.[i] ?? 0;
		mono[i] = sum / channelCount;
	}
	if (targetSampleRate >= sourceSampleRate) return mono;
	const ratio = sourceSampleRate / targetSampleRate;
	const targetLength = Math.max(1, Math.round(sourceLength / ratio));
	const resampled = new Float32Array(targetLength);
	for (let i = 0; i < targetLength; i++) {
		const start = Math.floor(i * ratio);
		const end = Math.min(sourceLength, Math.max(start + 1, Math.floor((i + 1) * ratio)));
		let sum = 0;
		for (let j = start; j < end; j++) sum += mono[j] ?? 0;
		resampled[i] = sum / (end - start);
	}
	return resampled;
}

/** Encode mono float samples in [-1, 1] into a standard 16-bit PCM RIFF/WAVE byte buffer. */
export function encodePcm16Wav(samples: Float32Array, sampleRate: number) {
	const normalizedRate = Math.max(1, Math.round(sampleRate));
	const dataBytes = samples.length * 2;
	const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataBytes);
	const view = new DataView(buffer);
	const writeAscii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};
	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataBytes, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, normalizedRate, true);
	view.setUint32(28, normalizedRate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	writeAscii(36, "data");
	view.setUint32(40, dataBytes, true);
	for (let i = 0; i < samples.length; i++) {
		const sample = samples[i] ?? 0;
		const clamped = Number.isFinite(sample) ? Math.max(-1, Math.min(1, sample)) : 0;
		view.setInt16(
			WAV_HEADER_BYTES + i * 2,
			clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff),
			true,
		);
	}
	return new Uint8Array(buffer);
}

/** Decode a browser-recorded or uploaded audio Blob via Web Audio API and encode to mono 16-bit PCM WAV. */
export async function transcodeAudioBlobToWav(blob: Blob, filename = "practice-answer.wav"): Promise<File | null> {
	if (!blob.size) return null;
	const scope = globalThis as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
	const AudioCtx = scope.AudioContext ?? scope.webkitAudioContext;
	if (!AudioCtx) return null;
	const context = new AudioCtx();
	try {
		const encoded = await blob.arrayBuffer();
		const decoded = await context.decodeAudioData(encoded.slice(0));
		if (!decoded.numberOfChannels || !decoded.length) return null;
		const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) => decoded.getChannelData(index));
		const durationSeconds = decoded.duration > 0 ? decoded.duration : decoded.length / decoded.sampleRate;
		const targetRate = selectWavSampleRate(durationSeconds, decoded.sampleRate, MAX_AUDIO_BYTES);
		const mono = mixDownAndResampleMono(channels, decoded.sampleRate, targetRate);
		if (!mono.length) return null;
		const wavBytes = encodePcm16Wav(mono, targetRate);
		if (wavBytes.byteLength > MAX_AUDIO_BYTES) return null;
		return new File([wavBytes], filename, { type: "audio/wav" });
	} catch {
		return null;
	} finally {
		await context.close().catch(() => undefined);
	}
}

/** Validate an uploaded audio file and transcode container formats (WebM/MP4/Ogg) to PCM WAV for transcription. */
export function prepareAudioFile(file: File): Promise<File | null> {
	const accepted = acceptAudioFile(file);
	if (!accepted) return Promise.resolve(null);
	if (DIRECT_TRANSCRIBE_TYPES.includes(accepted.type)) return Promise.resolve(accepted);
	const stem = accepted.name.replace(/\.[^.]+$/, "") || "practice-answer";
	return transcodeAudioBlobToWav(accepted, `${stem}.wav`);
}

type RecordOptions = {
	onTick: (seconds: number) => void;
	/** The audio (null when empty or over 2 MB), its length, and whether the 2-minute limit stopped it. */
	onStop: (file: File | null, seconds: number, atLimit: boolean) => void;
};

/**
 * Starts recording from the microphone; rejects with a DOMException named NotAllowedError when it's blocked.
 * `stop` ends it and hands over the audio, `cancel` throws it away.
 */
export async function record({ onTick, onStop }: RecordOptions) {
	const media = await navigator.mediaDevices.getUserMedia({ audio: true });
	const mimeType = RECORDING_TYPES.find((type) => MediaRecorder.isTypeSupported(type));
	if (!mimeType) {
		for (const track of media.getTracks()) track.stop();
		throw new Error("No supported recording format.");
	}
	let recorder: MediaRecorder;
	try {
		recorder = new MediaRecorder(media, { mimeType, audioBitsPerSecond: 64_000 });
	} catch {
		recorder = new MediaRecorder(media, { mimeType });
	}
	const chunks: Blob[] = [];
	const started = Date.now();
	let bytes = 0;
	let atLimit = false;
	let cancelled = false;
	const elapsed = () => Math.min(MAX_SECONDS, Math.floor((Date.now() - started) / 1000));
	const finish = () => {
		window.clearInterval(timer);
		for (const track of media.getTracks()) track.stop();
		if (recorder.state !== "inactive") recorder.stop();
	};
	const timer = window.setInterval(() => {
		const seconds = elapsed();
		onTick(seconds);
		if (seconds < MAX_SECONDS) return;
		atLimit = true;
		finish();
	}, 250);
	recorder.ondataavailable = ({ data }) => {
		chunks.push(data);
		bytes += data.size;
		if (bytes > MAX_AUDIO_BYTES) finish();
	};
	recorder.onerror = finish;
	recorder.onstop = () => {
		if (cancelled) return;
		const seconds = elapsed();
		if (!bytes || bytes > MAX_AUDIO_BYTES) {
			onStop(null, seconds, atLimit);
			return;
		}
		const type = mimeType.split(";")[0] ?? "audio/webm";
		const recorded = new Blob(chunks, { type });
		void transcodeAudioBlobToWav(recorded, "practice-answer.wav").then((file) => {
			if (cancelled) return;
			onStop(file, seconds, atLimit);
		});
	};
	recorder.start(1000);
	return {
		stop: finish,
		cancel: () => {
			cancelled = true;
			finish();
		},
	};
}

// ---- The browser's own speech (Web Speech API) ----

type RecognitionResult = ArrayLike<{ transcript: string }> & { isFinal: boolean };
type Recognition = {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	onresult: ((event: { results: ArrayLike<RecognitionResult> }) => void) | null;
	onerror: ((event: { error: string }) => void) | null;
	onend: (() => void) | null;
	start: () => void;
	stop: () => void;
	abort: () => void;
};
type RecognitionConstructor = new () => Recognition;

const recognition = () => {
	const scope = globalThis as {
		SpeechRecognition?: RecognitionConstructor;
		webkitSpeechRecognition?: RecognitionConstructor;
	};
	return scope.SpeechRecognition ?? scope.webkitSpeechRecognition;
};

/** Chrome, Edge and Safari take dictation; Firefox doesn't. */
export const canDictate = () => Boolean(recognition());

/** Every major browser can read text aloud. */
export const canSpeakAloud = () => typeof speechSynthesis !== "undefined";

type DictateOptions = {
	lang: string;
	onTick: (seconds: number) => void;
	/** Everything heard so far. */
	onText: (text: string) => void;
	/** What was heard, how long it took, and whether the 2-minute limit stopped it. */
	onStop: (text: string, seconds: number, atLimit: boolean) => void;
	/** The browser's reason: "not-allowed", "no-speech", "network", "audio-capture"… */
	onError: (error: string) => void;
};

/**
 * Dictation by the browser's own speech service, for when no connection can transcribe. Words arrive as they're heard;
 * this app records and uploads nothing, though the browser's maker may process the audio. `stop` ends it and hands
 * over the text, `cancel` throws it away.
 */
export function dictate({ lang, onTick, onText, onStop, onError }: DictateOptions) {
	const Recognition = recognition();
	if (!Recognition) throw new Error("Dictation is unavailable.");
	const session = new Recognition();
	session.lang = lang;
	session.continuous = true;
	session.interimResults = true;
	const started = Date.now();
	let text = "";
	let atLimit = false;
	let ended = false;
	const elapsed = () => Math.min(MAX_SECONDS, Math.floor((Date.now() - started) / 1000));
	const timer = window.setInterval(() => {
		const seconds = elapsed();
		onTick(seconds);
		if (seconds < MAX_SECONDS) return;
		atLimit = true;
		session.stop();
	}, 250);
	session.onresult = (event) => {
		text = Array.from(event.results, (result) => result[0]?.transcript ?? "")
			.join(" ")
			.replace(/\s+/g, " ")
			.trim();
		onText(text);
	};
	session.onerror = (event) => {
		if (event.error === "aborted") return;
		ended = true;
		window.clearInterval(timer);
		onError(event.error);
	};
	// The browser may end a long or silent session itself; what it heard counts as the answer.
	session.onend = () => {
		window.clearInterval(timer);
		if (ended) return;
		ended = true;
		onStop(text, elapsed(), atLimit);
	};
	session.start();
	return {
		stop: () => session.stop(),
		cancel: () => {
			ended = true;
			window.clearInterval(timer);
			session.abort();
		},
	};
}

/** Reads text aloud with the browser's voice, preferring one on this device for the language. */
export function speakAloud(text: string, lang: string, onEnd?: () => void) {
	speechSynthesis.cancel();
	const utterance = new SpeechSynthesisUtterance(text);
	utterance.lang = lang;
	const language = lang.slice(0, 2).toLowerCase();
	const voices = speechSynthesis.getVoices().filter((voice) => voice.lang.toLowerCase().startsWith(language));
	const voice = voices.find((item) => item.localService) ?? voices[0];
	if (voice) utterance.voice = voice;
	utterance.onend = () => onEnd?.();
	utterance.onerror = () => onEnd?.();
	speechSynthesis.speak(utterance);
	return () => {
		utterance.onend = null;
		utterance.onerror = null;
		speechSynthesis.cancel();
	};
}

/** "0:47" */
export const clock = (seconds: number, locale: string) =>
	`${new Intl.NumberFormat(locale, { useGrouping: false }).format(Math.floor(seconds / 60))}:${new Intl.NumberFormat(locale, { minimumIntegerDigits: 2, useGrouping: false }).format(seconds % 60)}`;

// ---- "Write numbers as digits" ----

const SMALL = [
	"zero",
	"one",
	"two",
	"three",
	"four",
	"five",
	"six",
	"seven",
	"eight",
	"nine",
	"ten",
	"eleven",
	"twelve",
	"thirteen",
	"fourteen",
	"fifteen",
	"sixteen",
	"seventeen",
	"eighteen",
	"nineteen",
];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: Record<string, number> = { thousand: 1000, million: 1_000_000 };
const WORD = `(?:${[...SMALL, ...TENS, "hundred", ...Object.keys(SCALES)].join("|")})\\b`;
// "fifty four", "twenty-five", "one hundred and twenty": "and" only joins after hundred or thousand.
const NUMBER = `\\b${WORD}(?:(?:[\\s-]+|(?<=hundred|thousand)\\s+and\\s+)${WORD})*`;
const PERCENT = String.raw`\s+per\s?cent\b`;
const RANGE = new RegExp(`(${NUMBER})(\\s+to\\s+)(${NUMBER})(${PERCENT})`, "gi");
const PHRASE = new RegExp(`(${NUMBER})(${PERCENT})?`, "gi");

/** The value of a spelled-out English number, or null when the words don't form one ("nineteen ninety"). */
function parse(phrase: string) {
	let total = 0;
	let current = 0;
	let last: "small" | "ten" | "hundred" | "scale" | null = null;
	for (const word of phrase.toLowerCase().split(/[\s-]+/)) {
		const small = SMALL.indexOf(word);
		const ten = TENS.indexOf(word);
		if (word === "and") continue;
		if (small >= 0) {
			if (last === "small" || (last === "ten" && (small === 0 || small >= 10))) return null;
			current += small;
			last = "small";
		} else if (ten >= 0) {
			if (last === "small" || last === "ten") return null;
			current += (ten + 2) * 10;
			last = "ten";
		} else if (word === "hundred") {
			if ((last !== "small" && last !== "ten") || current >= 100) return null;
			current *= 100;
			last = "hundred";
		} else {
			if (last === null || last === "scale") return null;
			total += current * (SCALES[word] ?? 1);
			current = 0;
			last = "scale";
		}
	}
	return total + current;
}

/**
 * Rewrites spelled-out numbers as digits: "fifty four to seventy one percent" → "54% to 71%", "eighteen customers"
 * → "18 customers". Numbers under ten stay words ("a six person team") unless they're a percentage; everything
 * else is left as it was.
 */
export function writeNumbersAsDigits(text: string) {
	return text.replace(RANGE, "$1$4$2$3$4").replace(PHRASE, (match, words: string, percent: string | undefined) => {
		const value = parse(words);
		if (value === null || (value < 10 && !percent)) return match;
		return percent ? `${value}%` : String(value);
	});
}
