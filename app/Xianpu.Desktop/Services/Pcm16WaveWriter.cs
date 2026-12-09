using System.IO;
using System.Runtime.InteropServices;
using NAudio.Wave;

namespace Xianpu.Desktop.Services;

internal static class Pcm16WaveWriter
{
    public static byte[] Mono(int sampleRate, ReadOnlySpan<double> samples, double gain) =>
        Write(sampleRate, 1, samples, samples, gain);

    public static byte[] Stereo(int sampleRate, ReadOnlySpan<double> left, ReadOnlySpan<double> right, double gain = 1.0) =>
        Write(sampleRate, 2, left, right, gain);

    private static byte[] Write(int sampleRate, int channels, ReadOnlySpan<double> left, ReadOnlySpan<double> right, double gain)
    {
        const int framesPerBlock = 1024;
        var format = new WaveFormat(sampleRate, 16, channels);
        var frameCount = Math.Min(left.Length, right.Length);
        using var output = new MemoryStream(checked(64 + frameCount * format.BlockAlign));
        using (var writer = new WaveFileWriter(output, format))
        {
            Span<short> pcm = stackalloc short[framesPerBlock * channels];
            for (var start = 0; start < frameCount;)
            {
                var frames = Math.Min(framesPerBlock, frameCount - start);
                for (var frame = 0; frame < frames; frame++)
                {
                    var sample = frame * channels;
                    pcm[sample] = Quantize(left[start + frame], gain);
                    if (channels == 2)
                        pcm[sample + 1] = Quantize(right[start + frame], gain);
                }

                writer.Write(MemoryMarshal.AsBytes(pcm[..(frames * channels)]));
                start += frames;
            }
        }

        return output.ToArray();
    }

    private static short Quantize(double sample, double gain) =>
        (short)(Math.Clamp(sample * gain, -1.0, 1.0) * short.MaxValue);
}
