using NAudio.Wave;
using NAudio.Wave.SampleProviders;

namespace Xianpu.Desktop.Services;

internal static class AudioRangeDecoder
{
    public static bool TryReadMono(
        string path, double startSeconds, double durationSeconds, int maxSampleRate,
        out float[] samples, out int sampleRate, out string? error)
    {
        samples = [];
        sampleRate = 0;
        error = null;

        try
        {
            using var reader = new AudioFileReader(path);
            if (startSeconds >= reader.TotalTime.TotalSeconds && startSeconds > 0)
                return false;

            reader.CurrentTime = TimeSpan.FromSeconds(Math.Max(0, startSeconds));
            ISampleProvider source = reader;
            var channels = source.WaveFormat.Channels;
            if (channels > 1)
            {
                var average = new float[channels, 1];
                for (var channel = 0; channel < channels; channel++)
                    average[channel, 0] = 1f / channels;
                source = new ChannelMixerSampleProvider(source, average);
            }

            var rate = Math.Min(maxSampleRate, source.WaveFormat.SampleRate);
            if (rate < source.WaveFormat.SampleRate)
                source = new WdlResamplingSampleProvider(source, rate);

            var limit = (int)Math.Min(int.MaxValue, Math.Ceiling(durationSeconds * rate));
            var available = (int)Math.Clamp(Math.Ceiling((reader.TotalTime - reader.CurrentTime).TotalSeconds * rate), 0, limit);
            var result = new float[available];
            var written = 0;
            while (written < result.Length)
            {
                var read = source.Read(result.AsSpan(written, Math.Min(4096, result.Length - written)));
                if (read == 0)
                    break;
                written += read;
            }

            if (written == 0)
                return false;

            if (written != result.Length)
                Array.Resize(ref result, written);
            samples = result;
            sampleRate = rate;
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
    }
}
