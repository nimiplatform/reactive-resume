import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
	clock,
	encodePcm16Wav,
	mixDownAndResampleMono,
	prepareAudioFile,
	selectWavSampleRate,
	transcodeAudioBlobToWav,
	writeNumbersAsDigits,
} from "./recorder";

afterEach(() => {
	vi.unstubAllGlobals();
});

it("formats elapsed time with locale digits and two-digit seconds", () => {
	expect(clock(67, "en-US")).toBe("1:07");
	expect(clock(67, "ar-SA")).toBe("١:٠٧");
	expect(clock(0, "ar-SA")).toBe("٠:٠٠");
});

describe("PCM WAV encoding and transcoding", () => {
	it("writes a valid 16-bit mono RIFF/WAVE header and clamps float samples", () => {
		const samples = new Float32Array([-1.5, -1, 0, 0.5, 1, 1.5, Number.NaN]);
		const wav = encodePcm16Wav(samples, 16_000);
		const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
		const ascii = (start: number, len: number) => String.fromCharCode(...wav.slice(start, start + len));

		expect(wav.byteLength).toBe(44 + samples.length * 2);
		expect(ascii(0, 4)).toBe("RIFF");
		expect(view.getUint32(4, true)).toBe(36 + samples.length * 2);
		expect(ascii(8, 4)).toBe("WAVE");
		expect(ascii(12, 4)).toBe("fmt ");
		expect(view.getUint32(16, true)).toBe(16);
		expect(view.getUint16(20, true)).toBe(1);
		expect(view.getUint16(22, true)).toBe(1);
		expect(view.getUint32(24, true)).toBe(16_000);
		expect(view.getUint32(28, true)).toBe(32_000);
		expect(view.getUint16(32, true)).toBe(2);
		expect(view.getUint16(34, true)).toBe(16);
		expect(ascii(36, 4)).toBe("data");
		expect(view.getUint32(40, true)).toBe(samples.length * 2);

		expect(view.getInt16(44, true)).toBe(-32768);
		expect(view.getInt16(46, true)).toBe(-32768);
		expect(view.getInt16(48, true)).toBe(0);
		expect(view.getInt16(50, true)).toBe(16384);
		expect(view.getInt16(52, true)).toBe(32767);
		expect(view.getInt16(54, true)).toBe(32767);
		expect(view.getInt16(56, true)).toBe(0);
	});

	it("downmixes stereo to mono, resamples cleanly, and picks a sample rate within the 2 MB limit", () => {
		const left = new Float32Array([1, 1, 0, 0, -1, -1]);
		const right = new Float32Array([0, 0, 0, 0, -1, -1]);
		const mono = mixDownAndResampleMono([left, right], 48_000, 16_000);
		expect(mono.length).toBe(2);
		expect(mono[0]).toBeCloseTo((0.5 + 0.5 + 0) / 3, 5);
		expect(mono[1]).toBeCloseTo((0 + -1 + -1) / 3, 5);

		expect(selectWavSampleRate(30, 48_000)).toBe(16_000);
		expect(selectWavSampleRate(90, 48_000)).toBe(11_025);
		expect(selectWavSampleRate(120, 48_000)).toBe(8_000);
	});

	it("decodes a recorded WebM blob through AudioContext and produces an audio/wav File", async () => {
		const close = vi.fn(async () => undefined);
		const decodeAudioData = vi.fn(async () => ({
			numberOfChannels: 2,
			sampleRate: 48_000,
			length: 6,
			duration: 6 / 48_000,
			getChannelData: (ch: number) =>
				ch === 0 ? new Float32Array([0.5, 0.5, 0.5, -0.5, -0.5, -0.5]) : new Float32Array(6),
		}));
		vi.stubGlobal(
			"AudioContext",
			class FakeAudioContext {
				decodeAudioData = decodeAudioData;
				close = close;
			},
		);

		const webm = new Blob([new Uint8Array([1, 2, 3, 4])], { type: "audio/webm" });
		const wavFile = await transcodeAudioBlobToWav(webm, "answer.wav");
		expect(wavFile).not.toBeNull();
		if (!wavFile) return;
		expect(wavFile.type).toBe("audio/wav");
		expect(wavFile.name).toBe("answer.wav");
		const bytes = new Uint8Array(await wavFile.arrayBuffer());
		expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
		expect(String.fromCharCode(...bytes.slice(8, 12))).toBe("WAVE");
		expect(close).toHaveBeenCalledTimes(1);

		const directWav = new File([bytes], "direct.wav", { type: "audio/x-wav" });
		const preparedDirect = await prepareAudioFile(directWav);
		expect(preparedDirect?.type).toBe("audio/wav");
		expect(decodeAudioData).toHaveBeenCalledTimes(1);

		const uploadedWebm = new File([new Uint8Array([9, 8, 7])], "memo.webm", { type: "audio/webm" });
		const preparedWebm = await prepareAudioFile(uploadedWebm);
		expect(preparedWebm?.type).toBe("audio/wav");
		expect(preparedWebm?.name).toBe("memo.wav");
		expect(decodeAudioData).toHaveBeenCalledTimes(2);
	});
});

describe("writeNumbersAsDigits", () => {
	it("rewrites spelled-out numbers and percentages, leaving everything else as it was", () => {
		expect(
			writeNumbersAsDigits(
				"I led a six person team. We interviewed eighteen customers. Activation went from fifty four to seventy one percent over twelve weeks.",
			),
		).toBe("I led a six person team. We interviewed 18 customers. Activation went from 54% to 71% over 12 weeks.");
		expect(writeNumbersAsDigits("Twenty-five per cent of one hundred and twenty users")).toBe("25% of 120 users");
		expect(writeNumbersAsDigits("No one said nineteen ninety, someone said two thousand twenty six.")).toBe(
			"No one said nineteen ninety, someone said 2026.",
		);
	});
});
