namespace Xianpu.Desktop.Services;

public sealed record PitchDetectionResult(
    double FrequencyHz,
    double Confidence,
    double RmsLevel,
    int NearestMidi,
    string NoteNameWithOctave,
    double CentsError,
    int? MatchedTuningStringIndex = null, // 0=6th string .. 5=1st string (matches GuitarTuning.OpenMidi)
    int? TargetStringMidi = null,
    double? TargetStringCentsError = null);

/// <summary>
/// Pure-C# zero-dependency YIN fundamental frequency (pitch) detector optimized for acoustic &amp; electric guitar (55 Hz - 1200 Hz)
/// including noisy or bass-starved laptop/PC microphones.
/// Applies 2nd-order Butterworth high-pass + 2nd-order low-pass pre-filtering, cumulative mean normalized difference (CMNDF),
/// sub-harmonic (2x/3x lag) fundamental verification to eliminate octave-up errors on low strings (E2/A2), and parabolic interpolation.
/// </summary>
public static class PitchDetector
{
    public const double DefaultA4Hz = 440.0;
    public const double MinGuitarHz = 55.0;   // A1 (comfortably below Drop C = 65.4 Hz)
    public const double MaxGuitarHz = 1200.0; // Above 19th fret high e

    public static PitchDetectionResult? Detect(
        ReadOnlySpan<float> samples,
        int sampleRate = 44100,
        double a4Hz = DefaultA4Hz,
        GuitarTuning? tuning = null,
        int? lockedTuningStringIndex = null,
        float minRmsThreshold = 0.008f)
    {
        if (samples.Length < 1024 || sampleRate < 8000)
            return null;

        var validA4 = a4Hz is >= 410.0 and <= 470.0 ? a4Hz : DefaultA4Hz;

        // Determine effective pitch search bounds (narrowed cleanly when single string is locked)
        var minHz = MinGuitarHz;
        var maxHz = MaxGuitarHz;
        double hpfCutoffHz = 56.0;
        double lpfCutoffHz = 1250.0;

        if (tuning is not null && tuning.OpenMidi.Length == 6 && lockedTuningStringIndex is >= 0 and <= 5)
        {
            var targetHz = MidiToFrequency(tuning.OpenMidi[lockedTuningStringIndex.Value], validA4);
            // Allow ±6 semitones around the locked string so far-detuned strings still track while rejecting wrong strings/harmonics
            minHz = Math.Clamp(targetHz * 0.7071, MinGuitarHz, MaxGuitarHz * 0.8);
            maxHz = Math.Clamp(targetHz * 1.4142, minHz * 1.25, MaxGuitarHz);
            hpfCutoffHz = Math.Clamp(targetHz * 0.58, 52.0, 220.0);
            lpfCutoffHz = Math.Clamp(targetHz * 3.4, 480.0, 1450.0);
        }

        // 1. DC offset removal + guitar-band pre-filter (removes 50/60 Hz hum, desk rumble, fan hiss & pick noise)
        double sum = 0;
        for (var i = 0; i < samples.Length; i++)
            sum += samples[i];
        var dc = (float)(sum / samples.Length);

        var filtered = new float[samples.Length];
        for (var i = 0; i < samples.Length; i++)
            filtered[i] = samples[i] - dc;

        // 2nd-order Butterworth HPF + 2nd-order Butterworth LPF (minimal ringing, zero sub-cent frequency bias after settling)
        ApplyHighPassBiquad(filtered, sampleRate, hpfCutoffHz);
        ApplyLowPassBiquad(filtered, sampleRate, Math.Min(lpfCutoffHz, sampleRate * 0.42));

        // Discard initial IIR filter settling transient (~14ms at 44.1 kHz) so YIN difference function sees pure steady-state periodicity
        var skip = Math.Min(640, filtered.Length / 6);
        var clean = filtered.AsSpan(skip);

        // 2. Band-limited RMS energy gate
        double sumSq = 0;
        for (var i = 0; i < clean.Length; i++)
        {
            var v = clean[i];
            sumSq += v * v;
        }
        var rms = Math.Sqrt(sumSq / clean.Length);
        if (rms < minRmsThreshold)
            return null;

        var minLag = Math.Max(2, (int)Math.Floor(sampleRate / maxHz));
        var maxLag = Math.Min(clean.Length / 2 - 2, (int)Math.Ceiling(sampleRate / minHz));
        if (maxLag <= minLag + 2)
            return null;

        var windowLen = clean.Length - maxLag;
        var cmndf = new double[maxLag + 1];

        // 3. Difference function d(tau) & Cumulative Mean Normalized Difference d'(tau)
        cmndf[0] = 1.0;
        double runningSum = 0.0;
        for (var tau = 1; tau <= maxLag; tau++)
        {
            double d = 0.0;
            for (var j = 0; j < windowLen; j++)
            {
                var delta = clean[j] - clean[j + tau];
                d += delta * delta;
            }
            runningSum += d;
            cmndf[tau] = runningSum > 1e-12 ? d * tau / runningSum : 1.0;
        }

        // 4. Absolute threshold dip search (standard YIN threshold = 0.15)
        const double yinThreshold = 0.15;
        var bestTau = -1;
        for (var tau = minLag; tau <= maxLag; tau++)
        {
            if (cmndf[tau] < yinThreshold)
            {
                while (tau + 1 <= maxLag && cmndf[tau + 1] < cmndf[tau])
                    tau++;
                bestTau = tau;
                break;
            }
        }

        // Fallback to global minimum if periodic signal is slightly noisier (e.g. mellow nylon/neck pickup/laptop mic)
        if (bestTau < 0)
        {
            var minVal = double.MaxValue;
            for (var tau = minLag; tau <= maxLag; tau++)
            {
                if (cmndf[tau] < minVal)
                {
                    minVal = cmndf[tau];
                    bestTau = tau;
                }
            }
            if (minVal > 0.26 || bestTau < minLag)
                return null;
        }

        // 5. Sub-harmonic fundamental verification (eliminates octave-up jumps on low strings E2/A2 when laptop mic attenuates fundamental).
        // When a bass-starved mic boosts the 2nd harmonic, lag T shows residual mismatch from the weak fundamental & odd harmonics,
        // whereas lag 2*T (true fundamental period) yields a strictly deeper CMNDF valley. Genuine higher notes have equal/worse valleys at 2*T.
        var bestVal = cmndf[bestTau];
        for (var mult = 2; mult <= 3; mult++)
        {
            var center = bestTau * mult;
            if (center > maxLag - 2)
                break;

            var searchLo = Math.Max(minLag, center - Math.Max(2, mult));
            var searchHi = Math.Min(maxLag, center + Math.Max(2, mult));
            var subTau = center;
            var subVal = cmndf[center];
            for (var t = searchLo; t <= searchHi; t++)
            {
                if (cmndf[t] < subVal)
                {
                    subVal = cmndf[t];
                    subTau = t;
                }
            }

            if (subVal < 0.22 &&
                ((subVal < bestVal * 0.72 && (bestVal - subVal) >= 0.015) ||
                 (bestVal > 0.06 && subVal < bestVal - 0.025)))
            {
                bestTau = subTau;
                bestVal = subVal;
                break;
            }
        }

        // 6. Parabolic interpolation around bestTau for sub-cent precision
        double refinedTau = bestTau;
        if (bestTau > minLag && bestTau < maxLag)
        {
            var s0 = cmndf[bestTau - 1];
            var s1 = cmndf[bestTau];
            var s2 = cmndf[bestTau + 1];
            var denom = 2.0 * (s0 - 2.0 * s1 + s2);
            if (Math.Abs(denom) > 1e-12)
            {
                var shift = Math.Clamp((s0 - s2) / denom, -0.5, 0.5);
                refinedTau = bestTau + shift;
            }
        }

        var freqHz = sampleRate / refinedTau;
        if (freqHz < minHz * 0.92 || freqHz > maxHz * 1.08)
            return null;

        var confidence = Math.Clamp(1.0 - cmndf[bestTau], 0.0, 1.0);
        var midiFloat = 69.0 + 12.0 * Math.Log2(freqHz / validA4);
        var nearestMidi = (int)Math.Round(midiFloat);
        var cents = (midiFloat - nearestMidi) * 100.0;
        var noteName = MusicTheoryCatalog.MidiToNoteWithOctave(nearestMidi, preferFlats: false);

        int? matchedStr = null;
        int? targetMidi = null;
        double? targetCents = null;

        if (tuning is not null && tuning.OpenMidi.Length == 6)
        {
            if (lockedTuningStringIndex is >= 0 and <= 5)
            {
                matchedStr = lockedTuningStringIndex.Value;
                targetMidi = tuning.OpenMidi[matchedStr.Value];
                targetCents = (midiFloat - targetMidi.Value) * 100.0;
            }
            else
            {
                var bestIdx = 0;
                var bestDist = double.MaxValue;
                for (var s = 0; s < 6; s++)
                {
                    var dist = Math.Abs(midiFloat - tuning.OpenMidi[s]);
                    if (dist < bestDist)
                    {
                        bestDist = dist;
                        bestIdx = s;
                    }
                }
                matchedStr = bestIdx;
                targetMidi = tuning.OpenMidi[bestIdx];
                targetCents = (midiFloat - targetMidi.Value) * 100.0;
            }
        }

        return new PitchDetectionResult(
            FrequencyHz: freqHz,
            Confidence: confidence,
            RmsLevel: rms,
            NearestMidi: nearestMidi,
            NoteNameWithOctave: noteName,
            CentsError: cents,
            MatchedTuningStringIndex: matchedStr,
            TargetStringMidi: targetMidi,
            TargetStringCentsError: targetCents);
    }

    public static double MidiToFrequency(int midiNote, double a4Hz = DefaultA4Hz) =>
        a4Hz * Math.Pow(2.0, (midiNote - 69) / 12.0);

    private static void ApplyHighPassBiquad(float[] buffer, int sampleRate, double cutoffHz)
    {
        const double q = 0.7071067811865476; // Butterworth
        var w0 = 2.0 * Math.PI * cutoffHz / sampleRate;
        var cosW0 = Math.Cos(w0);
        var alpha = Math.Sin(w0) / (2.0 * q);
        var a0 = 1.0 + alpha;

        var b0 = (1.0 + cosW0) * 0.5 / a0;
        var b1 = -(1.0 + cosW0) / a0;
        var b2 = b0;
        var a1 = -2.0 * cosW0 / a0;
        var a2 = (1.0 - alpha) / a0;

        ApplyBiquad(buffer, b0, b1, b2, a1, a2);
    }

    private static void ApplyLowPassBiquad(float[] buffer, int sampleRate, double cutoffHz)
    {
        const double q = 0.7071067811865476; // Butterworth
        var w0 = 2.0 * Math.PI * cutoffHz / sampleRate;
        var cosW0 = Math.Cos(w0);
        var alpha = Math.Sin(w0) / (2.0 * q);
        var a0 = 1.0 + alpha;

        var b0 = (1.0 - cosW0) * 0.5 / a0;
        var b1 = (1.0 - cosW0) / a0;
        var b2 = b0;
        var a1 = -2.0 * cosW0 / a0;
        var a2 = (1.0 - alpha) / a0;

        ApplyBiquad(buffer, b0, b1, b2, a1, a2);
    }

    private static void ApplyBiquad(float[] buffer, double b0, double b1, double b2, double a1, double a2)
    {
        double z1 = 0.0;
        double z2 = 0.0;
        for (var i = 0; i < buffer.Length; i++)
        {
            double x = buffer[i];
            double y = b0 * x + z1;
            z1 = b1 * x - a1 * y + z2;
            z2 = b2 * x - a2 * y;
            buffer[i] = (float)y;
        }
    }
}
