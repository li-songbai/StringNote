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
/// Pure-C# zero-dependency YIN fundamental frequency (pitch) detector optimized for acoustic &amp; electric guitar (55 Hz - 1200 Hz).
/// Uses cumulative mean normalized difference (CMNDF) + parabolic interpolation for sub-cent tuning precision.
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

        // 1. RMS energy gate + DC offset removal
        double sum = 0;
        for (var i = 0; i < samples.Length; i++)
            sum += samples[i];
        var dc = (float)(sum / samples.Length);

        double sumSq = 0;
        for (var i = 0; i < samples.Length; i++)
        {
            var v = samples[i] - dc;
            sumSq += v * v;
        }
        var rms = Math.Sqrt(sumSq / samples.Length);
        if (rms < minRmsThreshold)
            return null;

        var minLag = Math.Max(2, (int)Math.Floor(sampleRate / MaxGuitarHz));
        var maxLag = Math.Min(samples.Length / 2 - 2, (int)Math.Ceiling(sampleRate / MinGuitarHz));
        if (maxLag <= minLag + 2)
            return null;

        var windowLen = samples.Length - maxLag;
        var diff = new double[maxLag + 1];
        var cmndf = new double[maxLag + 1];

        // 2. Difference function d(tau) & Cumulative Mean Normalized Difference d'(tau)
        cmndf[0] = 1.0;
        double runningSum = 0.0;
        for (var tau = 1; tau <= maxLag; tau++)
        {
            double d = 0.0;
            for (var j = 0; j < windowLen; j++)
            {
                var delta = (samples[j] - dc) - (samples[j + tau] - dc);
                d += delta * delta;
            }
            diff[tau] = d;
            runningSum += d;
            cmndf[tau] = runningSum > 1e-12 ? d * tau / runningSum : 1.0;
        }

        // 3. Absolute threshold dip search (standard YIN threshold = 0.15)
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

        // Fallback to global minimum if periodic signal is slightly noisier (e.g. mellow nylon/neck pickup)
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
            if (minVal > 0.28 || bestTau < minLag)
                return null;
        }

        // 4. Parabolic interpolation around bestTau for sub-sample precision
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
        if (freqHz < MinGuitarHz * 0.9 || freqHz > MaxGuitarHz * 1.1)
            return null;

        var confidence = Math.Clamp(1.0 - cmndf[bestTau], 0.0, 1.0);
        var validA4 = a4Hz is >= 410.0 and <= 470.0 ? a4Hz : DefaultA4Hz;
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
}
