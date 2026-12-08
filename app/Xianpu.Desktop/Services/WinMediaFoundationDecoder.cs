using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Zero-dependency Windows Media Foundation Source Reader PCM decoder (mfplat.dll + mfreadwrite.dll, built into Windows 7/10/11).
/// Decodes MP3 / FLAC / M4A / AAC / WMA / WAV directly into mono float PCM samples so automatic Chroma key detection
/// works out-of-the-box on any Windows PC WITHOUT requiring external ffmpeg!
/// </summary>
public static class WinMediaFoundationDecoder
{
    private const uint MfVersion = (0x0002 << 16) | 0x0070; // MF_VERSION for Windows 7+
    private const uint MfStartupLight = 1;                  // MFSTARTUP_LITE (no sockets needed)
    private const uint StreamIndexFirstAudio = 0xFFFFFFFC;  // MF_SOURCE_READER_FIRST_AUDIO_STREAM
    private const uint StreamIndexAllStreams = 0xFFFFFFFE;  // MF_SOURCE_READER_ALL_STREAMS
    private const uint StreamIndexMediaSource = 0xFFFFFFFF; // MF_SOURCE_READER_MEDIASOURCE
    private const int SourceReaderEndOfStream = 1;          // MF_SOURCE_READERF_ENDOFSTREAM

    private static readonly Guid MfMtMajorType = new("48EBA18E-F8C9-4687-BF11-0A74C9F96A8F");
    private static readonly Guid MfMediaTypeAudio = new("73647561-0000-0010-8000-00AA00389B71");
    private static readonly Guid MfMtAudioSubtype = new("F7E34C9A-42E8-4714-B74B-CB29D72C35E5");
    private static readonly Guid MfAudioFormatPcm = new("00000001-0000-0010-8000-00AA00389B71");
    private static readonly Guid MfAudioFormatFloat = new("00000003-0000-0010-8000-00AA00389B71");
    private static readonly Guid MfMtAudioNumChannels = new("37E48BF5-645E-4C5B-89DE-ADA9E29B696A");
    private static readonly Guid MfMtAudioSamplesPerSecond = new("5FAEEAE7-0290-4C31-9E8A-C534F68D9DBA");
    private static readonly Guid MfMtAudioBitsPerSample = new("F2DEB57F-40FA-4764-AA33-ED4F2D1FF669");
    private static readonly Guid MfPdDuration = new("6C990D33-BB8E-477A-8598-0D5D96FCD88A");

    public static bool TryDecodeMonoSamples(
        string filePath,
        double maxSeconds,
        out float[] monoSamples,
        out int sampleRate,
        out string? error) =>
        TryDecodeMonoRange(
            filePath,
            startSeconds: 0,
            maxDurationSeconds: maxSeconds,
            targetMaxSampleRate: 0,
            out monoSamples,
            out sampleRate,
            out _,
            out error);

    public static bool TryDecodeMonoRange(
        string filePath,
        double startSeconds,
        double maxDurationSeconds,
        int targetMaxSampleRate,
        out float[] monoSamples,
        out int sampleRate,
        out double totalDurationSeconds,
        out string? error)
    {
        monoSamples = [];
        sampleRate = 0;
        totalDurationSeconds = 0;
        error = null;

        if (!OperatingSystem.IsWindows() || string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
        {
            error = "当前环境不支持 Media Foundation 解码。";
            return false;
        }

        var startedMf = false;
        IMFSourceReader? reader = null;
        IMFMediaType? reqType = null;
        IMFMediaType? actualType = null;

        try
        {
            var hr = MFStartup(MfVersion, MfStartupLight);
            if (hr != 0)
            {
                error = $"MFStartup 失败 (0x{hr:X8})";
                return false;
            }
            startedMf = true;

            var fileUri = new Uri(Path.GetFullPath(filePath), UriKind.Absolute).AbsoluteUri;
            hr = MFCreateSourceReaderFromURL(fileUri, IntPtr.Zero, out reader);
            if (hr != 0 || reader is null)
            {
                hr = MFCreateSourceReaderFromURL(Path.GetFullPath(filePath), IntPtr.Zero, out reader);
                if (hr != 0 || reader is null)
                {
                    error = $"无法读取音频流 (0x{hr:X8})";
                    return false;
                }
            }

            // Locate the first audio stream index explicitly (0..7) so stream index constants never fail across Windows Server/Desktop SKUs
            uint audioStreamIndex = StreamIndexFirstAudio;
            for (uint s = 0; s < 8; s++)
            {
                if (reader.GetCurrentMediaType(s, out var probeType) == 0 && probeType is not null)
                {
                    try
                    {
                        if (probeType.GetMajorType(out var major) == 0 && major == MfMediaTypeAudio)
                        {
                            audioStreamIndex = s;
                            break;
                        }
                    }
                    finally
                    {
                        SafeRelease(probeType);
                    }
                }
            }

            _ = reader.SetStreamSelection(StreamIndexAllStreams, 0);
            hr = reader.SetStreamSelection(audioStreamIndex, 1);
            if (hr != 0)
            {
                error = $"未检测到可解码的音频轨 (0x{hr:X8})";
                return false;
            }

            // Request uncompressed 16-bit PCM output
            hr = MFCreateMediaType(out reqType);
            if (hr != 0 || reqType is null)
            {
                error = "无法创建音频解码格式描述。";
                return false;
            }

            var majorAudio = MfMediaTypeAudio;
            var subPcm = MfAudioFormatPcm;
            var keyMajor = MfMtMajorType;
            var keySub = MfMtAudioSubtype;
            var keyBits = MfMtAudioBitsPerSample;
            _ = reqType.SetGUID(ref keyMajor, ref majorAudio);
            _ = reqType.SetGUID(ref keySub, ref subPcm);
            _ = reqType.SetUINT32(ref keyBits, 16);

            hr = reader.SetCurrentMediaType(audioStreamIndex, IntPtr.Zero, reqType);
            if (hr != 0)
            {
                // Fallback: request 32-bit float PCM (or let MF pick default bit depth)
                var subFloat = MfAudioFormatFloat;
                _ = reqType.SetGUID(ref keySub, ref subFloat);
                _ = reqType.SetUINT32(ref keyBits, 32);
                hr = reader.SetCurrentMediaType(audioStreamIndex, IntPtr.Zero, reqType);
                if (hr != 0)
                {
                    _ = reqType.DeleteItem(ref keyBits);
                    _ = reqType.SetGUID(ref keySub, ref subPcm);
                    hr = reader.SetCurrentMediaType(audioStreamIndex, IntPtr.Zero, reqType);
                    if (hr != 0)
                    {
                        error = $"音频编码不受系统支持 (0x{hr:X8})";
                        return false;
                    }
                }
            }

            hr = reader.GetCurrentMediaType(audioStreamIndex, out actualType);
            if (hr != 0 || actualType is null)
            {
                error = "无法读取解码后的音频参数。";
                return false;
            }

            var keyCh = MfMtAudioNumChannels;
            var keySr = MfMtAudioSamplesPerSecond;
            _ = actualType.GetUINT32(ref keyCh, out var channels);
            _ = actualType.GetUINT32(ref keySr, out var sr);
            _ = actualType.GetUINT32(ref keyBits, out var bits);
            _ = actualType.GetGUID(ref keySub, out var actualSub);

            if (channels == 0 || sr < 8000 || (bits != 16 && bits != 24 && bits != 32))
            {
                error = "解码输出参数异常。";
                return false;
            }

            var rawSr = (int)sr;
            var decimFactor = targetMaxSampleRate >= 8000 && rawSr > targetMaxSampleRate * 1.5
                ? Math.Max(1, rawSr / targetMaxSampleRate)
                : 1;
            sampleRate = rawSr / decimFactor;

            // Query total presentation duration if available (in 100-ns units)
            totalDurationSeconds = TryReadDurationSeconds(reader);

            // Seek to startSeconds if requested (e.g., user's A-B chorus loop)
            var safeStartSec = Math.Max(0, startSeconds);
            var seekSucceeded = false;
            if (safeStartSec >= 0.35)
                seekSucceeded = TrySeekReader(reader, safeStartSec);

            var skipRawFramesRemaining = !seekSucceeded && safeStartSec >= 0.35
                ? (long)Math.Round(rawSr * safeStartSec)
                : 0L;

            var isFloat = actualSub == MfAudioFormatFloat && bits == 32;
            var bytesPerSample = (int)(bits / 8);
            var frameStride = (int)channels * bytesPerSample;
            var clampedDurSec = Math.Clamp(maxDurationSeconds, 3.0, 270.0);
            var maxOutFrames = (int)Math.Ceiling(sampleRate * clampedDurSec);
            var mono = new List<float>(Math.Min(maxOutFrames, sampleRate * 45));
            var scratch = Array.Empty<byte>();
            var decimAcc = 0.0;
            var decimCount = 0;
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var emptySampleSpins = 0;

            while (mono.Count < maxOutFrames && sw.ElapsedMilliseconds < 9500 && emptySampleSpins < 64)
            {
                hr = reader.ReadSample(
                    audioStreamIndex,
                    0,
                    out _,
                    out var streamFlags,
                    out _,
                    out var sample);

                if (hr != 0)
                    break;

                if ((streamFlags & SourceReaderEndOfStream) != 0)
                {
                    SafeRelease(sample);
                    break;
                }

                // MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED = 0x20: refresh format parameters if decoder renegotiated
                if ((streamFlags & 0x20) != 0)
                {
                    SafeRelease(actualType);
                    if (reader.GetCurrentMediaType(audioStreamIndex, out actualType) == 0 && actualType is not null)
                    {
                        _ = actualType.GetUINT32(ref keyCh, out channels);
                        _ = actualType.GetUINT32(ref keySr, out sr);
                        _ = actualType.GetUINT32(ref keyBits, out bits);
                        _ = actualType.GetGUID(ref keySub, out actualSub);
                        if (channels > 0 && sr >= 8000 && (bits == 16 || bits == 24 || bits == 32))
                        {
                            rawSr = (int)sr;
                            decimFactor = targetMaxSampleRate >= 8000 && rawSr > targetMaxSampleRate * 1.5
                                ? Math.Max(1, rawSr / targetMaxSampleRate)
                                : 1;
                            sampleRate = rawSr / decimFactor;
                            decimAcc = 0;
                            decimCount = 0;
                            maxOutFrames = (int)Math.Ceiling(sampleRate * clampedDurSec);
                            isFloat = actualSub == MfAudioFormatFloat && bits == 32;
                            bytesPerSample = (int)(bits / 8);
                            frameStride = (int)channels * bytesPerSample;
                        }
                    }
                }

                if (sample is null)
                {
                    emptySampleSpins++;
                    continue;
                }

                emptySampleSpins = 0;
                IMFMediaBuffer? buffer = null;
                try
                {
                    if (sample.ConvertToContiguousBuffer(out buffer) == 0 && buffer is not null)
                    {
                        if (buffer.Lock(out var dataPtr, out _, out var curLen) == 0)
                        {
                            try
                            {
                                if (dataPtr == IntPtr.Zero || curLen < frameStride)
                                    continue;
                                var totalFramesInBuf = (int)(curLen / frameStride);
                                if (skipRawFramesRemaining >= totalFramesInBuf)
                                {
                                    skipRawFramesRemaining -= totalFramesInBuf;
                                    continue;
                                }

                                var startFrameInBuf = (int)skipRawFramesRemaining;
                                skipRawFramesRemaining = 0;

                                var neededRaw = (long)(maxOutFrames - mono.Count) * decimFactor;
                                var availRaw = totalFramesInBuf - startFrameInBuf;
                                var takeRaw = (int)Math.Min(availRaw, neededRaw);
                                if (takeRaw <= 0)
                                    continue;

                                var copyBytes = (startFrameInBuf + takeRaw) * frameStride;
                                if (scratch.Length < copyBytes)
                                    scratch = new byte[copyBytes];
                                Marshal.Copy(dataPtr, scratch, 0, copyBytes);

                                for (var f = startFrameInBuf; f < startFrameInBuf + takeRaw; f++)
                                {
                                    double sum = 0;
                                    var baseIdx = f * frameStride;
                                    for (var c = 0; c < channels; c++)
                                    {
                                        var pos = baseIdx + c * bytesPerSample;
                                        double v = (isFloat, bits) switch
                                        {
                                            (true, 32) => BitConverter.ToSingle(scratch, pos),
                                            (false, 16) => BitConverter.ToInt16(scratch, pos) / 32768.0,
                                            (false, 24) => (scratch[pos] | (scratch[pos + 1] << 8) | ((sbyte)scratch[pos + 2] << 16)) / 8388608.0,
                                            (false, 32) => BitConverter.ToInt32(scratch, pos) / 2147483648.0,
                                            _ => 0.0
                                        };
                                        sum += v;
                                    }

                                    var monoSample = sum / channels;
                                    if (decimFactor == 1)
                                    {
                                        mono.Add((float)monoSample);
                                    }
                                    else
                                    {
                                        decimAcc += monoSample;
                                        decimCount++;
                                        if (decimCount >= decimFactor)
                                        {
                                            mono.Add((float)(decimAcc / decimCount));
                                            decimAcc = 0;
                                            decimCount = 0;
                                            if (mono.Count >= maxOutFrames)
                                                break;
                                        }
                                    }
                                }
                            }
                            finally
                            {
                                _ = buffer.Unlock();
                            }
                        }
                    }
                }
                finally
                {
                    SafeRelease(buffer);
                    SafeRelease(sample);
                }
            }

            if (mono.Count < 1024)
            {
                error = "未解码出足够长度的音频采样。";
                return false;
            }

            monoSamples = mono.ToArray();
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
        finally
        {
            SafeRelease(actualType);
            SafeRelease(reqType);
            SafeRelease(reader);
            if (startedMf)
            {
                try { _ = MFShutdown(); } catch { }
            }
        }
    }

    /// <summary>
    /// Decodes an entire audio file (MP3/WAV/M4A/FLAC/WMA, up to <paramref name="maxSeconds"/>) into stereo 44.1 kHz
    /// float PCM arrays for zero-drift WSOLA time-stretching and sample-accurate waveOut playback.
    /// </summary>
    public static bool TryDecodeStereo44100(
        string filePath,
        double maxSeconds,
        out float[] left,
        out float[] right,
        out double durationSeconds,
        out string? error)
    {
        left = [];
        right = [];
        durationSeconds = 0;
        error = null;

        if (!OperatingSystem.IsWindows() || string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
        {
            error = "当前环境不支持 Media Foundation 解码。";
            return false;
        }

        var startedMf = false;
        IMFSourceReader? reader = null;
        IMFMediaType? reqType = null;
        IMFMediaType? actualType = null;

        try
        {
            var hr = MFStartup(MfVersion, MfStartupLight);
            if (hr != 0)
            {
                error = $"MFStartup 失败 (0x{hr:X8})";
                return false;
            }
            startedMf = true;

            var fileUri = new Uri(Path.GetFullPath(filePath), UriKind.Absolute).AbsoluteUri;
            hr = MFCreateSourceReaderFromURL(fileUri, IntPtr.Zero, out reader);
            if (hr != 0 || reader is null)
            {
                hr = MFCreateSourceReaderFromURL(Path.GetFullPath(filePath), IntPtr.Zero, out reader);
                if (hr != 0 || reader is null)
                {
                    error = $"无法读取音频流 (0x{hr:X8})";
                    return false;
                }
            }

            uint audioStreamIndex = StreamIndexFirstAudio;
            for (uint s = 0; s < 8; s++)
            {
                if (reader.GetCurrentMediaType(s, out var probeType) == 0 && probeType is not null)
                {
                    try
                    {
                        if (probeType.GetMajorType(out var major) == 0 && major == MfMediaTypeAudio)
                        {
                            audioStreamIndex = s;
                            break;
                        }
                    }
                    finally
                    {
                        SafeRelease(probeType);
                    }
                }
            }

            _ = reader.SetStreamSelection(StreamIndexAllStreams, 0);
            hr = reader.SetStreamSelection(audioStreamIndex, 1);
            if (hr != 0)
            {
                error = $"未检测到可解码的音频轨 (0x{hr:X8})";
                return false;
            }

            hr = MFCreateMediaType(out reqType);
            if (hr != 0 || reqType is null)
            {
                error = "无法创建音频解码格式描述。";
                return false;
            }

            var majorAudio = MfMediaTypeAudio;
            var subPcm = MfAudioFormatPcm;
            var keyMajor = MfMtMajorType;
            var keySub = MfMtAudioSubtype;
            var keyBits = MfMtAudioBitsPerSample;
            _ = reqType.SetGUID(ref keyMajor, ref majorAudio);
            _ = reqType.SetGUID(ref keySub, ref subPcm);
            _ = reqType.SetUINT32(ref keyBits, 16);

            hr = reader.SetCurrentMediaType(audioStreamIndex, IntPtr.Zero, reqType);
            if (hr != 0)
            {
                var subFloat = MfAudioFormatFloat;
                _ = reqType.SetGUID(ref keySub, ref subFloat);
                _ = reqType.SetUINT32(ref keyBits, 32);
                hr = reader.SetCurrentMediaType(audioStreamIndex, IntPtr.Zero, reqType);
                if (hr != 0)
                {
                    _ = reqType.DeleteItem(ref keyBits);
                    _ = reqType.SetGUID(ref keySub, ref subPcm);
                    hr = reader.SetCurrentMediaType(audioStreamIndex, IntPtr.Zero, reqType);
                    if (hr != 0)
                    {
                        error = $"音频编码不受系统支持 (0x{hr:X8})";
                        return false;
                    }
                }
            }

            hr = reader.GetCurrentMediaType(audioStreamIndex, out actualType);
            if (hr != 0 || actualType is null)
            {
                error = "无法读取解码后的音频参数。";
                return false;
            }

            var keyCh = MfMtAudioNumChannels;
            var keySr = MfMtAudioSamplesPerSecond;
            _ = actualType.GetUINT32(ref keyCh, out var channels);
            _ = actualType.GetUINT32(ref keySr, out var sr);
            _ = actualType.GetUINT32(ref keyBits, out var bits);
            _ = actualType.GetGUID(ref keySub, out var actualSub);

            if (channels == 0 || sr < 8000 || (bits != 16 && bits != 24 && bits != 32))
            {
                error = "解码输出参数异常。";
                return false;
            }

            var rawSr = (int)sr;
            var clampedMaxSec = Math.Clamp(maxSeconds, 5.0, 420.0);
            var probedDur = TryReadDurationSeconds(reader);
            if (probedDur > clampedMaxSec + 2.0)
            {
                error = $"音频时长超过托管变速上限 ({clampedMaxSec:F0}s)";
                return false;
            }

            var maxRawFrames = (int)Math.Ceiling(rawSr * clampedMaxSec);
            var estCap = probedDur > 0 ? Math.Min(maxRawFrames, (int)(rawSr * (probedDur + 0.5))) : Math.Min(maxRawFrames, rawSr * 45);
            var listL = new List<float>(Math.Max(4096, estCap));
            var listR = new List<float>(Math.Max(4096, estCap));

            var isFloat = actualSub == MfAudioFormatFloat && bits == 32;
            var bytesPerSample = (int)(bits / 8);
            var frameStride = (int)channels * bytesPerSample;
            var scratch = Array.Empty<byte>();
            var sw = System.Diagnostics.Stopwatch.StartNew();
            var emptySampleSpins = 0;

            while (listL.Count < maxRawFrames && sw.ElapsedMilliseconds < 12000 && emptySampleSpins < 64)
            {
                hr = reader.ReadSample(audioStreamIndex, 0, out _, out var streamFlags, out _, out var sample);
                if (hr != 0) break;

                if ((streamFlags & SourceReaderEndOfStream) != 0)
                {
                    SafeRelease(sample);
                    break;
                }

                if ((streamFlags & 0x20) != 0)
                {
                    SafeRelease(actualType);
                    if (reader.GetCurrentMediaType(audioStreamIndex, out actualType) == 0 && actualType is not null)
                    {
                        _ = actualType.GetUINT32(ref keyCh, out channels);
                        _ = actualType.GetUINT32(ref keySr, out sr);
                        _ = actualType.GetUINT32(ref keyBits, out bits);
                        _ = actualType.GetGUID(ref keySub, out actualSub);
                        if (channels > 0 && sr >= 8000 && (bits == 16 || bits == 24 || bits == 32))
                        {
                            rawSr = (int)sr;
                            isFloat = actualSub == MfAudioFormatFloat && bits == 32;
                            bytesPerSample = (int)(bits / 8);
                            frameStride = (int)channels * bytesPerSample;
                            maxRawFrames = (int)Math.Ceiling(rawSr * clampedMaxSec);
                        }
                    }
                }

                if (sample is null)
                {
                    emptySampleSpins++;
                    continue;
                }

                emptySampleSpins = 0;
                IMFMediaBuffer? buffer = null;
                try
                {
                    if (sample.ConvertToContiguousBuffer(out buffer) == 0 && buffer is not null)
                    {
                        if (buffer.Lock(out var dataPtr, out _, out var curLen) == 0)
                        {
                            try
                            {
                                if (dataPtr == IntPtr.Zero || curLen < frameStride) continue;
                                var totalFrames = (int)(curLen / frameStride);
                                var take = Math.Min(totalFrames, maxRawFrames - listL.Count);
                                if (take <= 0) continue;

                                var copyBytes = take * frameStride;
                                if (scratch.Length < copyBytes)
                                    scratch = new byte[copyBytes];
                                Marshal.Copy(dataPtr, scratch, 0, copyBytes);

                                for (var f = 0; f < take; f++)
                                {
                                    var baseIdx = f * frameStride;
                                    float ReadCh(int ch)
                                    {
                                        var pos = baseIdx + ch * bytesPerSample;
                                        return (isFloat, bits) switch
                                        {
                                            (true, 32) => BitConverter.ToSingle(scratch, pos),
                                            (false, 16) => BitConverter.ToInt16(scratch, pos) / 32768.0f,
                                            (false, 24) => (scratch[pos] | (scratch[pos + 1] << 8) | ((sbyte)scratch[pos + 2] << 16)) / 8388608.0f,
                                            (false, 32) => BitConverter.ToInt32(scratch, pos) / 2147483648.0f,
                                            _ => 0.0f
                                        };
                                    }

                                    var sL = ReadCh(0);
                                    var sR = channels >= 2 ? ReadCh(1) : sL;
                                    listL.Add(sL);
                                    listR.Add(sR);
                                }
                            }
                            finally
                            {
                                _ = buffer.Unlock();
                            }
                        }
                    }
                }
                finally
                {
                    SafeRelease(buffer);
                    SafeRelease(sample);
                }
            }

            if (listL.Count < 1024)
            {
                error = "未解码出足够长度的音频采样。";
                return false;
            }

            var (resL, resR) = PcmTimeStretcher.ResampleStereoTo44100(listL.ToArray(), listR.ToArray(), rawSr);
            left = resL;
            right = resR;
            durationSeconds = resL.Length / (double)PcmTimeStretcher.TargetSampleRate;
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
        finally
        {
            SafeRelease(actualType);
            SafeRelease(reqType);
            SafeRelease(reader);
            if (startedMf)
            {
                try { _ = MFShutdown(); } catch { }
            }
        }
    }

    private static double TryReadDurationSeconds(IMFSourceReader reader)
    {
        var pv = Marshal.AllocHGlobal(24);
        try
        {
            for (var i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
            var keyDur = MfPdDuration;
            var hr = reader.GetPresentationAttribute(StreamIndexMediaSource, ref keyDur, pv);
            if (hr != 0) return 0;
            var vt = (ushort)Marshal.ReadInt16(pv, 0);
            // VT_UI8 = 21, VT_I8 = 20
            if (vt is 20 or 21)
            {
                var hns = Marshal.ReadInt64(pv, 8);
                if (hns > 0)
                    return hns / 10_000_000.0;
            }
            return 0;
        }
        catch
        {
            return 0;
        }
        finally
        {
            Marshal.FreeHGlobal(pv);
        }
    }

    private static bool TrySeekReader(IMFSourceReader reader, double startSeconds)
    {
        var pv = Marshal.AllocHGlobal(24);
        try
        {
            for (var i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
            Marshal.WriteInt16(pv, 0, 20); // VT_I8 = 20
            var hns = (long)Math.Round(Math.Max(0, startSeconds) * 10_000_000.0);
            Marshal.WriteInt64(pv, 8, hns);
            var guidNull = Guid.Empty;
            var hr = reader.SetCurrentPosition(ref guidNull, pv);
            return hr == 0;
        }
        catch
        {
            return false;
        }
        finally
        {
            Marshal.FreeHGlobal(pv);
        }
    }

    private static void SafeRelease(object? comObj)
    {
        if (comObj is not null && Marshal.IsComObject(comObj))
        {
            try { Marshal.ReleaseComObject(comObj); } catch { }
        }
    }

    [DllImport("mfplat.dll", ExactSpelling = true)]
    private static extern int MFStartup(uint version, uint dwFlags);

    [DllImport("mfplat.dll", ExactSpelling = true)]
    private static extern int MFShutdown();

    [DllImport("mfplat.dll", ExactSpelling = true)]
    private static extern int MFCreateMediaType(out IMFMediaType ppMFType);

    [DllImport("mfreadwrite.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern int MFCreateSourceReaderFromURL(
        [MarshalAs(UnmanagedType.LPWStr)] string pwszURL,
        IntPtr pAttributes,
        out IMFSourceReader ppSourceReader);

    // ─── Minimal COM vtable definitions (exact Windows SDK order!) ──────────────
    // IMFAttributes (30 methods) -> IMFMediaType inherits IMFAttributes
    [ComImport]
    [Guid("44AE0FA8-EA31-4109-8D2E-4CAE4997C555")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMFMediaType
    {
        // IMFAttributes (slots 3..32)
        [PreserveSig] int GetItem(ref Guid guidKey, IntPtr pValue);
        [PreserveSig] int GetItemType(ref Guid guidKey, out int pType);
        [PreserveSig] int CompareItem(ref Guid guidKey, IntPtr value, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] int Compare(IntPtr pTheirs, int matchType, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] int GetUINT32(ref Guid guidKey, out uint punValue);
        [PreserveSig] int GetUINT64(ref Guid guidKey, out ulong punValue);
        [PreserveSig] int GetDouble(ref Guid guidKey, out double pfValue);
        [PreserveSig] int GetGUID(ref Guid guidKey, out Guid pguidValue);
        [PreserveSig] int GetStringLength(ref Guid guidKey, out uint pcchLength);
        [PreserveSig] int GetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] int GetAllocatedString(ref Guid guidKey, out IntPtr ppwszValue, out uint pcchLength);
        [PreserveSig] int GetBlobSize(ref Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] int GetBlob(ref Guid guidKey, [Out] byte[] pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] int GetAllocatedBlob(ref Guid guidKey, out IntPtr ppBuf, out uint pcbSize);
        [PreserveSig] int GetUnknown(ref Guid guidKey, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        [PreserveSig] int SetItem(ref Guid guidKey, IntPtr value);
        [PreserveSig] int DeleteItem(ref Guid guidKey);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid guidKey, uint unValue);
        [PreserveSig] int SetUINT64(ref Guid guidKey, ulong unValue);
        [PreserveSig] int SetDouble(ref Guid guidKey, double fValue);
        [PreserveSig] int SetGUID(ref Guid guidKey, ref Guid guidValue);
        [PreserveSig] int SetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] int SetBlob(ref Guid guidKey, [In] byte[] pBuf, uint cbBufSize);
        [PreserveSig] int SetUnknown(ref Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(out uint pcItems);
        [PreserveSig] int GetItemByIndex(uint unIndex, out Guid pguidKey, IntPtr pValue);
        [PreserveSig] int CopyAllItems(IntPtr pDest);

        // IMFMediaType (slots 33..37)
        [PreserveSig] int GetMajorType(out Guid pguidMajorType);
        [PreserveSig] int IsCompressedFormat([MarshalAs(UnmanagedType.Bool)] out bool pfCompressed);
        [PreserveSig] int IsEqual(IMFMediaType pIMediaType, out uint pdwFlags);
        [PreserveSig] int GetRepresentation(Guid guidRepresentation, out IntPtr ppvRepresentation);
        [PreserveSig] int FreeRepresentation(Guid guidRepresentation, IntPtr pvRepresentation);
    }

    [ComImport]
    [Guid("70AE66F2-C809-4E4F-8915-BDCB406B7993")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMFSourceReader
    {
        [PreserveSig] int GetStreamSelection(uint dwStreamIndex, out int pfSelected);
        [PreserveSig] int SetStreamSelection(uint dwStreamIndex, int fSelected);
        [PreserveSig] int GetNativeMediaType(uint dwStreamIndex, uint dwMediaTypeIndex, out IMFMediaType ppMediaType);
        [PreserveSig] int GetCurrentMediaType(uint dwStreamIndex, out IMFMediaType ppMediaType);
        [PreserveSig] int SetCurrentMediaType(uint dwStreamIndex, IntPtr pdwStreamIndex, IMFMediaType pMediaType);
        [PreserveSig] int SetCurrentPosition(ref Guid guidTimeFormat, IntPtr varPosition);
        [PreserveSig] int ReadSample(uint dwStreamIndex, uint dwControlFlags, out uint pdwActualStreamIndex, out int pdwStreamFlags, out long pllTimestamp, out IMFSample? ppSample);
        [PreserveSig] int Flush(uint dwStreamIndex);
        [PreserveSig] int GetServiceForStream(uint dwStreamIndex, ref Guid guidService, ref Guid riid, out IntPtr ppvObject);
        [PreserveSig] int GetPresentationAttribute(uint dwStreamIndex, ref Guid guidAttribute, IntPtr pvarAttribute);
    }

    [ComImport]
    [Guid("C40A00F2-B93A-4D80-AE8C-5A1C634F58E4")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMFSample
    {
        // IMFAttributes (30 methods)
        [PreserveSig] int GetItem(ref Guid guidKey, IntPtr pValue);
        [PreserveSig] int GetItemType(ref Guid guidKey, out int pType);
        [PreserveSig] int CompareItem(ref Guid guidKey, IntPtr value, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] int Compare(IntPtr pTheirs, int matchType, [MarshalAs(UnmanagedType.Bool)] out bool pbResult);
        [PreserveSig] int GetUINT32(ref Guid guidKey, out uint punValue);
        [PreserveSig] int GetUINT64(ref Guid guidKey, out ulong punValue);
        [PreserveSig] int GetDouble(ref Guid guidKey, out double pfValue);
        [PreserveSig] int GetGUID(ref Guid guidKey, out Guid pguidValue);
        [PreserveSig] int GetStringLength(ref Guid guidKey, out uint pcchLength);
        [PreserveSig] int GetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] StringBuilder pwszValue, uint cchBufSize, out uint pcchLength);
        [PreserveSig] int GetAllocatedString(ref Guid guidKey, out IntPtr ppwszValue, out uint pcchLength);
        [PreserveSig] int GetBlobSize(ref Guid guidKey, out uint pcbBlobSize);
        [PreserveSig] int GetBlob(ref Guid guidKey, [Out] byte[] pBuf, uint cbBufSize, out uint pcbBlobSize);
        [PreserveSig] int GetAllocatedBlob(ref Guid guidKey, out IntPtr ppBuf, out uint pcbSize);
        [PreserveSig] int GetUnknown(ref Guid guidKey, ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
        [PreserveSig] int SetItem(ref Guid guidKey, IntPtr value);
        [PreserveSig] int DeleteItem(ref Guid guidKey);
        [PreserveSig] int DeleteAllItems();
        [PreserveSig] int SetUINT32(ref Guid guidKey, uint unValue);
        [PreserveSig] int SetUINT64(ref Guid guidKey, ulong unValue);
        [PreserveSig] int SetDouble(ref Guid guidKey, double fValue);
        [PreserveSig] int SetGUID(ref Guid guidKey, ref Guid guidValue);
        [PreserveSig] int SetString(ref Guid guidKey, [MarshalAs(UnmanagedType.LPWStr)] string wszValue);
        [PreserveSig] int SetBlob(ref Guid guidKey, [In] byte[] pBuf, uint cbBufSize);
        [PreserveSig] int SetUnknown(ref Guid guidKey, [MarshalAs(UnmanagedType.IUnknown)] object pUnknown);
        [PreserveSig] int LockStore();
        [PreserveSig] int UnlockStore();
        [PreserveSig] int GetCount(out uint pcItems);
        [PreserveSig] int GetItemByIndex(uint unIndex, out Guid pguidKey, IntPtr pValue);
        [PreserveSig] int CopyAllItems(IntPtr pDest);

        // IMFSample (14 methods)
        [PreserveSig] int GetSampleFlags(out uint pdwSampleFlags);
        [PreserveSig] int SetSampleFlags(uint dwSampleFlags);
        [PreserveSig] int GetSampleTime(out long phnsSampleTime);
        [PreserveSig] int SetSampleTime(long hnsSampleTime);
        [PreserveSig] int GetSampleDuration(out long phnsSampleDuration);
        [PreserveSig] int SetSampleDuration(long hnsSampleDuration);
        [PreserveSig] int GetBufferCount(out uint pdwBufferCount);
        [PreserveSig] int GetBufferByIndex(uint dwIndex, out IMFMediaBuffer ppBuffer);
        [PreserveSig] int ConvertToContiguousBuffer(out IMFMediaBuffer ppBuffer);
        [PreserveSig] int AddBuffer(IMFMediaBuffer pBuffer);
        [PreserveSig] int RemoveBufferByIndex(uint dwIndex);
        [PreserveSig] int RemoveAllBuffers();
        [PreserveSig] int GetTotalLength(out uint pcbTotalLength);
        [PreserveSig] int CopyToBuffer(IMFMediaBuffer pBuffer);
    }

    [ComImport]
    [Guid("045FA593-8799-42B8-BC8D-8968C6453507")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMFMediaBuffer
    {
        [PreserveSig] int Lock(out IntPtr ppbBuffer, out uint pcbMaxLength, out uint pcbCurrentLength);
        [PreserveSig] int Unlock();
        [PreserveSig] int GetCurrentLength(out uint pcbCurrentLength);
        [PreserveSig] int SetCurrentLength(uint cbCurrentLength);
        [PreserveSig] int GetMaxLength(out uint pcbMaxLength);
    }
}
