using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

namespace Xianpu.Desktop.Services;

public sealed record LoopbackSourceOption(
    string Id,
    string DisplayName,
    uint? TargetProcessId,
    bool ExcludeSelf);

public sealed record LoopbackCaptureResult(
    bool Success,
    string Message,
    float[] MonoSamples,
    int SampleRate,
    string? TempWavPath,
    double CapturedSeconds,
    bool UsedProcessLoopback = false);

/// <summary>
/// Zero-dependency Windows WASAPI Loopback audio listener (official Windows Core Audio API).
/// - On Windows 10 (21H2 / Build 20348+) &amp; Windows 11, uses Process Loopback so it can either
///   (1) capture all system audio while automatically excluding StringNote itself (no fretboard self-capture), or
///   (2) capture ONLY a specific music player (e.g. NetEase Cloud Music, QQ Music, Chrome/Edge).
/// - On older Windows 10 builds, automatically falls back to classic shared-mode endpoint loopback.
/// Captures a short local practice snippet (up to 20s) without touching any platform-encrypted cache files.
/// </summary>
public sealed class SystemAudioLoopbackRecorder : IDisposable
{
    public const double MaxCaptureSeconds = 20.0;
    public const string DefaultAllExcludeSelfId = "all_exclude_self";

    private const int DataFlowRender = 0;
    private const int RoleConsole = 0;
    private const int ClsCtxAll = 23;
    private const int AudClntShareModeShared = 0;
    private const uint AudClntStreamFlagsLoopback = 0x00020000;
    private const uint AudClntBufferFlagsSilent = 0x00000002;
    private const ushort WaveFormatPcm = 1;
    private const ushort WaveFormatIeeeFloat = 3;
    private const ushort WaveFormatExtensible = 0xFFFE;
    private const ushort VtBlob = 65;

    private const int AudioClientActivationTypeProcessLoopback = 1;
    private const int ProcessLoopbackModeIncludeTargetProcessTree = 0;
    private const int ProcessLoopbackModeExcludeTargetProcessTree = 1;
    private const string VirtualAudioDeviceProcessLoopback = "VAD\\Process_Loopback";

    private static readonly Guid IidIAudioClient = new("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2");
    private static readonly Guid IidIAudioCaptureClient = new("C8ADBD64-E71E-48A0-A4DE-185C395CD317");
    private static readonly Guid SubFormatIeeeFloat = new("00000003-0000-0010-8000-00AA00389B71");
    private static readonly Guid SubFormatPcm = new("00000001-0000-0010-8000-00AA00389B71");

    private static readonly Dictionary<string, (string Label, int Priority)> KnownMediaApps = new(StringComparer.OrdinalIgnoreCase)
    {
        ["cloudmusic"] = ("网易云音乐", 1),
        ["QQMusic"] = ("QQ 音乐", 2),
        ["KuGou"] = ("酷狗音乐", 3),
        ["kwmusic"] = ("酷我音乐", 4),
        ["lx-music-desktop"] = ("洛雪音乐", 5),
        ["SodaMusic"] = ("汽水音乐", 6),
        ["YesPlayMusic"] = ("YesPlayMusic", 7),
        ["listen1"] = ("Listen 1", 8),
        ["Spotify"] = ("Spotify", 9),
        ["AppleMusic"] = ("Apple Music", 10),
        ["iTunes"] = ("iTunes", 11),
        ["foobar2000"] = ("foobar2000", 12),
        ["AIMP"] = ("AIMP", 13),
        ["MusicBee"] = ("MusicBee", 14),
        ["bilibili"] = ("哔哩哔哩", 15),
        ["msedge"] = ("Edge 浏览器", 20),
        ["chrome"] = ("Chrome 浏览器", 21),
        ["firefox"] = ("Firefox 浏览器", 22),
        ["360chrome"] = ("360 极速浏览器", 23),
        ["QQBrowser"] = ("QQ 浏览器", 24),
        ["PotPlayerMini64"] = ("PotPlayer", 30),
        ["PotPlayerMini"] = ("PotPlayer", 31),
        ["PotPlayer"] = ("PotPlayer", 32),
        ["vlc"] = ("VLC 播放器", 33),
        ["mpv"] = ("mpv 播放器", 34)
    };

    private CancellationTokenSource? _cts;
    private Task<LoopbackCaptureResult>? _captureTask;
    private bool _disposed;

    public bool IsCapturing => _captureTask is { IsCompleted: false };

    public static bool IsProcessLoopbackSupported()
    {
        if (!OperatingSystem.IsWindows())
            return false;
        var v = Environment.OSVersion.Version;
        return v.Major > 10 || (v.Major == 10 && v.Build >= 20348);
    }

    public static LoopbackSourceOption DefaultSourceOption => new(
        DefaultAllExcludeSelfId,
        IsProcessLoopbackSupported()
            ? "🌐 电脑全部声音（自动屏蔽弦笺自身）"
            : "🌐 电脑全部声音（系统混音）",
        TargetProcessId: null,
        ExcludeSelf: true);

    /// <summary>
    /// Lists the default "all apps (exclude StringNote)" option followed by currently running
    /// music players and browsers that can be targeted individually on Win10 21H2+ / Win11.
    /// </summary>
    public static List<LoopbackSourceOption> ListCandidateAudioSources()
    {
        var result = new List<LoopbackSourceOption> { DefaultSourceOption };
        if (!IsProcessLoopbackSupported())
            return result;

        try
        {
            var selfPid = Environment.ProcessId;
            var grouped = new Dictionary<string, (string Label, int Priority, uint Pid, bool HasWindow)>(StringComparer.OrdinalIgnoreCase);

            foreach (var proc in Process.GetProcesses())
            {
                try
                {
                    if (proc.Id == selfPid) continue;
                    var name = proc.ProcessName;
                    if (!KnownMediaApps.TryGetValue(name, out var meta))
                        continue;

                    var hasWindow = false;
                    try { hasWindow = proc.MainWindowHandle != IntPtr.Zero; } catch { }

                    // For multi-process Electron/Chromium apps, prefer the main window process (root of the audio tree)
                    if (!grouped.TryGetValue(meta.Label, out var existing) || (hasWindow && !existing.HasWindow))
                        grouped[meta.Label] = (meta.Label, meta.Priority, (uint)proc.Id, hasWindow);
                }
                catch
                {
                    // Ignore inaccessible or already-exited processes
                }
                finally
                {
                    proc.Dispose();
                }
            }

            foreach (var item in grouped.Values.OrderBy(x => x.Priority).ThenBy(x => x.Label))
            {
                result.Add(new LoopbackSourceOption(
                    Id: $"pid:{item.Pid}",
                    DisplayName: $"🎯 仅监听：{item.Label}",
                    TargetProcessId: item.Pid,
                    ExcludeSelf: false));
            }
        }
        catch
        {
            // Keep default option if process enumeration is restricted
        }

        return result;
    }

    public Task<LoopbackCaptureResult> StartCaptureAsync(
        Action<double, double>? onProgress = null,
        double maxSeconds = MaxCaptureSeconds,
        LoopbackSourceOption? source = null)
    {
        if (_disposed)
            return Task.FromResult(new LoopbackCaptureResult(false, "监听器已释放。", [], 0, null, 0));
        if (IsCapturing)
            return _captureTask!;

        var limitSec = Math.Clamp(maxSeconds, 3.0, MaxCaptureSeconds);
        var chosenSource = source ?? DefaultSourceOption;
        _cts?.Dispose();
        _cts = new CancellationTokenSource();
        var ct = _cts.Token;
        _captureTask = Task.Run(() => CaptureWorker(limitSec, chosenSource, onProgress, ct));
        return _captureTask;
    }

    public void RequestStop()
    {
        try { _cts?.Cancel(); } catch { }
    }

    private static LoopbackCaptureResult CaptureWorker(
        double maxSeconds,
        LoopbackSourceOption source,
        Action<double, double>? onProgress,
        CancellationToken ct)
    {
        // Try Windows 10 21H2+ / Win11 Process Loopback first (exclude self or target specific music player)
        if (IsProcessLoopbackSupported())
        {
            var isSpecificApp = source.TargetProcessId.HasValue && !source.ExcludeSelf;
            var targetPid = isSpecificApp ? source.TargetProcessId!.Value : (uint)Environment.ProcessId;
            var excludeTree = !isSpecificApp;

            if (TryActivateProcessLoopbackClient(targetPid, excludeTree, out var procClient, out var activateErr) && procClient is not null)
            {
                var procResult = CaptureProcessLoopbackClient(procClient, maxSeconds, source, isSpecificApp, onProgress, ct);
                // If process loopback failed to initialize on an unusual audio driver and user didn't force a single app, fall back cleanly
                if (procResult.Success || isSpecificApp || !procResult.Message.Contains("初始化失败", StringComparison.Ordinal))
                    return procResult;
            }
            else if (isSpecificApp)
            {
                return new LoopbackCaptureResult(
                    false,
                    $"定向监听「{source.DisplayName}」未启动（{activateErr}）。请先点击刷新列表或改选「🌐 电脑全部声音」重试。",
                    [],
                    0,
                    null,
                    0);
            }
        }

        // Classic Shared-Mode System Endpoint Loopback (compatible with all Windows 10/11 versions)
        return CaptureClassicEndpointLoopback(maxSeconds, onProgress, ct);
    }

    private static LoopbackCaptureResult CaptureProcessLoopbackClient(
        IAudioClient audioClient,
        double maxSeconds,
        LoopbackSourceOption source,
        bool isSpecificApp,
        Action<double, double>? onProgress,
        CancellationToken ct)
    {
        IntPtr pwfx = IntPtr.Zero;
        try
        {
            const int sampleRate = 44100;
            const ushort channels = 2;
            const ushort bitsPerSample = 16;
            const ushort blockAlign = channels * (bitsPerSample / 8);

            var fmt = new WaveFormatEx
            {
                wFormatTag = WaveFormatPcm,
                nChannels = channels,
                nSamplesPerSec = sampleRate,
                wBitsPerSample = bitsPerSample,
                nBlockAlign = blockAlign,
                nAvgBytesPerSec = sampleRate * blockAlign,
                cbSize = 0
            };

            pwfx = Marshal.AllocHGlobal(Marshal.SizeOf<WaveFormatEx>());
            Marshal.StructureToPtr(fmt, pwfx, fDeleteOld: false);

            var hr = audioClient.Initialize(
                AudClntShareModeShared,
                AudClntStreamFlagsLoopback,
                10_000_000,
                0,
                pwfx,
                IntPtr.Zero);
            if (hr != 0)
                return new LoopbackCaptureResult(false, $"进程音频监听初始化失败（0x{hr:X8}）。", [], 0, null, 0);

            var silenceHint = isSpecificApp
                ? $"未从「{source.DisplayName.Replace("🎯 仅监听：", "")}」监听到有效声音！请确认该软件正在播放且未静音；若仍无声，请切换为「🌐 电脑全部声音（自动屏蔽弦笺自身）」重试。"
                : "未监听到其他软件的歌声！请先在网易云音乐 / QQ 音乐 / 浏览器里点击播放歌曲，再点监听定调（已自动屏蔽弦笺自身发声）。";

            var modeLabel = isSpecificApp
                ? $"定向监听（{source.DisplayName.Replace("🎯 仅监听：", "")}）"
                : "进程隔离监听（已屏蔽弦笺自身）";

            return CapturePacketsLoop(
                audioClient,
                channels,
                sampleRate,
                blockAlign,
                bitsPerSample,
                isFloat: false,
                isPcm: true,
                maxSeconds,
                silenceHint,
                modeLabel,
                usedProcessLoopback: true,
                onProgress,
                ct);
        }
        catch (Exception ex)
        {
            return new LoopbackCaptureResult(false, $"进程音频监听异常：{ex.Message}", [], 0, null, 0);
        }
        finally
        {
            if (pwfx != IntPtr.Zero)
                Marshal.FreeHGlobal(pwfx);
            SafeReleaseCom(audioClient);
        }
    }

    private static LoopbackCaptureResult CaptureClassicEndpointLoopback(
        double maxSeconds,
        Action<double, double>? onProgress,
        CancellationToken ct)
    {
        IMMDeviceEnumerator? enumerator = null;
        IMMDevice? device = null;
        IAudioClient? audioClient = null;
        IntPtr pwfx = IntPtr.Zero;

        try
        {
            var enumeratorType = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
            if (enumeratorType is null)
                return new LoopbackCaptureResult(false, "当前系统不支持 WASAPI 音频监听。", [], 0, null, 0);

            enumerator = (IMMDeviceEnumerator)Activator.CreateInstance(enumeratorType)!;
            var hr = enumerator.GetDefaultAudioEndpoint(DataFlowRender, RoleConsole, out device);
            if (hr != 0 || device is null)
                return new LoopbackCaptureResult(false, "未找到可用的默认扬声器输出设备。", [], 0, null, 0);

            var iidClient = IidIAudioClient;
            hr = device.Activate(ref iidClient, ClsCtxAll, IntPtr.Zero, out var clientObj);
            if (hr != 0 || clientObj is not IAudioClient ac)
                return new LoopbackCaptureResult(false, $"无法激活系统音频监听会话（0x{hr:X8}）。", [], 0, null, 0);
            audioClient = ac;

            hr = audioClient.GetMixFormat(out pwfx);
            if (hr != 0 || pwfx == IntPtr.Zero)
                return new LoopbackCaptureResult(false, $"无法读取系统混音格式（0x{hr:X8}）。", [], 0, null, 0);

            var formatTag = (ushort)Marshal.ReadInt16(pwfx, 0);
            var channels = (ushort)Marshal.ReadInt16(pwfx, 2);
            var sampleRate = Marshal.ReadInt32(pwfx, 4);
            var blockAlign = (ushort)Marshal.ReadInt16(pwfx, 12);
            var bitsPerSample = (ushort)Marshal.ReadInt16(pwfx, 14);
            var cbSize = (ushort)Marshal.ReadInt16(pwfx, 16);

            var isFloat = formatTag == WaveFormatIeeeFloat;
            var isPcm = formatTag == WaveFormatPcm;
            if (formatTag == WaveFormatExtensible && cbSize >= 22)
            {
                var subBytes = new byte[16];
                Marshal.Copy(IntPtr.Add(pwfx, 24), subBytes, 0, 16);
                var subGuid = new Guid(subBytes);
                isFloat = subGuid == SubFormatIeeeFloat;
                isPcm = subGuid == SubFormatPcm;
            }

            if (channels == 0 || sampleRate < 8000 || (!isFloat && !isPcm))
                return new LoopbackCaptureResult(false, "当前声卡混音格式暂不支持直接监听。", [], 0, null, 0);

            hr = audioClient.Initialize(
                AudClntShareModeShared,
                AudClntStreamFlagsLoopback,
                10_000_000,
                0,
                pwfx,
                IntPtr.Zero);
            if (hr != 0)
                return new LoopbackCaptureResult(false, $"系统音频监听初始化失败（0x{hr:X8}），请确认扬声器未被独占占用。", [], 0, null, 0);

            return CapturePacketsLoop(
                audioClient,
                channels,
                sampleRate,
                blockAlign,
                bitsPerSample,
                isFloat,
                isPcm,
                maxSeconds,
                silenceHint: "未监听到有效歌声！请先在网易云音乐 / QQ 音乐 / 浏览器里点击播放歌曲，再点监听定调。",
                modeLabel: "系统混音监听",
                usedProcessLoopback: false,
                onProgress,
                ct);
        }
        catch (Exception ex)
        {
            return new LoopbackCaptureResult(false, $"系统音频监听异常：{ex.Message}", [], 0, null, 0);
        }
        finally
        {
            if (pwfx != IntPtr.Zero)
                Marshal.FreeCoTaskMem(pwfx);
            SafeReleaseCom(audioClient);
            SafeReleaseCom(device);
            SafeReleaseCom(enumerator);
        }
    }

    private static LoopbackCaptureResult CapturePacketsLoop(
        IAudioClient audioClient,
        ushort channels,
        int sampleRate,
        ushort blockAlign,
        ushort bitsPerSample,
        bool isFloat,
        bool isPcm,
        double maxSeconds,
        string silenceHint,
        string modeLabel,
        bool usedProcessLoopback,
        Action<double, double>? onProgress,
        CancellationToken ct)
    {
        IAudioCaptureClient? captureClient = null;
        var started = false;
        try
        {
            var iidCapture = IidIAudioCaptureClient;
            var hr = audioClient.GetService(ref iidCapture, out var capObj);
            if (hr != 0 || capObj is not IAudioCaptureClient cc)
                return new LoopbackCaptureResult(false, $"无法获取音频采集服务（0x{hr:X8}）。", [], 0, null, 0);
            captureClient = cc;

            hr = audioClient.Start();
            if (hr != 0)
                return new LoopbackCaptureResult(false, $"无法启动音频监听（0x{hr:X8}）。", [], 0, null, 0);
            started = true;

            var maxFrames = (int)Math.Ceiling(sampleRate * maxSeconds);
            var mono = new List<float>(Math.Min(maxFrames, sampleRate * 10));
            var bytesPerSample = Math.Max(1, bitsPerSample / 8);
            var rawScratch = Array.Empty<byte>();
            var sw = Stopwatch.StartNew();
            var lastReportMs = 0L;
            var lastRms = 0.0;
            var hasNonSilentAudio = false;

            while (!ct.IsCancellationRequested && mono.Count < maxFrames && sw.Elapsed.TotalSeconds < maxSeconds + 1.5)
            {
                hr = captureClient.GetNextPacketSize(out var packetFrames);
                if (hr != 0) break;

                if (packetFrames == 0)
                {
                    if (sw.ElapsedMilliseconds - lastReportMs >= 80)
                    {
                        lastReportMs = sw.ElapsedMilliseconds;
                        lastRms *= 0.65;
                        onProgress?.Invoke(Math.Min(maxSeconds, sw.Elapsed.TotalSeconds), lastRms);
                    }
                    Thread.Sleep(15);
                    continue;
                }

                while (packetFrames > 0 && mono.Count < maxFrames)
                {
                    hr = captureClient.GetBuffer(out var dataPtr, out var numFrames, out var flags, out _, out _);
                    if (hr != 0) break;

                    try
                    {
                        var framesToTake = (int)Math.Min(numFrames, (uint)(maxFrames - mono.Count));
                        var isSilent = (flags & AudClntBufferFlagsSilent) != 0 || dataPtr == IntPtr.Zero;

                        if (isSilent)
                        {
                            for (var f = 0; f < framesToTake; f++)
                                mono.Add(0f);
                            lastRms *= 0.5;
                        }
                        else
                        {
                            var byteCount = framesToTake * blockAlign;
                            if (rawScratch.Length < byteCount)
                                rawScratch = new byte[byteCount];
                            Marshal.Copy(dataPtr, rawScratch, 0, byteCount);

                            double sumSq = 0;
                            for (var f = 0; f < framesToTake; f++)
                            {
                                double frameSum = 0;
                                var frameOffset = f * blockAlign;
                                for (var ch = 0; ch < channels; ch++)
                                {
                                    var pos = frameOffset + ch * bytesPerSample;
                                    double sample = 0;
                                    if (isFloat && bitsPerSample == 32)
                                        sample = BitConverter.ToSingle(rawScratch, pos);
                                    else if (isPcm && bitsPerSample == 16)
                                        sample = BitConverter.ToInt16(rawScratch, pos) / 32768.0;
                                    else if (isPcm && bitsPerSample == 24)
                                        sample = (rawScratch[pos] | (rawScratch[pos + 1] << 8) | ((sbyte)rawScratch[pos + 2] << 16)) / 8388608.0;
                                    else if (isPcm && bitsPerSample == 32)
                                        sample = BitConverter.ToInt32(rawScratch, pos) / 2147483648.0;
                                    frameSum += sample;
                                }
                                var m = (float)Math.Clamp(frameSum / channels, -1.0, 1.0);
                                mono.Add(m);
                                sumSq += m * m;
                            }

                            var rms = framesToTake > 0 ? Math.Sqrt(sumSq / framesToTake) : 0;
                            if (rms > 0.002) hasNonSilentAudio = true;
                            lastRms = rms;
                        }
                    }
                    finally
                    {
                        captureClient.ReleaseBuffer(numFrames);
                    }

                    if (ct.IsCancellationRequested || mono.Count >= maxFrames)
                        break;

                    hr = captureClient.GetNextPacketSize(out packetFrames);
                    if (hr != 0) break;
                }

                if (sw.ElapsedMilliseconds - lastReportMs >= 80)
                {
                    lastReportMs = sw.ElapsedMilliseconds;
                    var sec = mono.Count > 0 ? (double)mono.Count / sampleRate : sw.Elapsed.TotalSeconds;
                    onProgress?.Invoke(Math.Min(maxSeconds, sec), lastRms);
                }
            }

            if (mono.Count < sampleRate / 2 || !hasNonSilentAudio)
                return new LoopbackCaptureResult(false, silenceHint, [], sampleRate, null, 0, usedProcessLoopback);

            var samples = mono.ToArray();
            var tempDir = Path.Combine(Path.GetTempPath(), "StringNoteLiveCaptures");
            Directory.CreateDirectory(tempDir);
            PruneOldTempCaptures(tempDir);

            var wavPath = Path.Combine(tempDir, $"live-chorus-{DateTime.Now:yyyyMMdd-HHmmss-fff}.wav");
            File.WriteAllBytes(wavPath, EncodeMonoPcm16Wav(samples, sampleRate));

            var capturedSec = (double)samples.Length / sampleRate;
            return new LoopbackCaptureResult(
                true,
                $"已通过「{modeLabel}」截取 {capturedSec:0.1} 秒音频并完成调性检测！",
                samples,
                sampleRate,
                wavPath,
                capturedSec,
                usedProcessLoopback);
        }
        finally
        {
            if (started)
            {
                try { audioClient.Stop(); } catch { }
            }
            SafeReleaseCom(captureClient);
        }
    }

    private static bool TryActivateProcessLoopbackClient(
        uint targetPid,
        bool excludeTree,
        out IAudioClient? audioClient,
        out string? error)
    {
        audioClient = null;
        error = null;

        var activationParams = new AudioClientActivationParams
        {
            ActivationType = AudioClientActivationTypeProcessLoopback,
            TargetProcessId = targetPid,
            ProcessLoopbackMode = excludeTree
                ? ProcessLoopbackModeExcludeTargetProcessTree
                : ProcessLoopbackModeIncludeTargetProcessTree
        };

        var paramsSize = Marshal.SizeOf<AudioClientActivationParams>();
        var paramsPtr = Marshal.AllocHGlobal(paramsSize);
        IActivateAudioInterfaceAsyncOperation? asyncOp = null;
        try
        {
            Marshal.StructureToPtr(activationParams, paramsPtr, fDeleteOld: false);
            var propVariant = new PropVariantBlob
            {
                vt = VtBlob,
                blob = new Blob
                {
                    cbSize = (uint)paramsSize,
                    pBlobData = paramsPtr
                }
            };

            using var completion = new ActivateCompletionHandler();
            var iidClient = IidIAudioClient;
            var hr = ActivateAudioInterfaceAsync(
                VirtualAudioDeviceProcessLoopback,
                ref iidClient,
                ref propVariant,
                completion,
                out asyncOp);
            if (hr != 0)
            {
                error = $"ActivateAudioInterfaceAsync=0x{hr:X8}";
                return false;
            }

            if (!completion.Wait(TimeSpan.FromSeconds(3)))
            {
                error = "激活超时";
                return false;
            }

            if (completion.ActivateHr != 0 || completion.ActivatedInterface is not IAudioClient client)
            {
                error = $"ActivateResult=0x{completion.ActivateHr:X8}";
                return false;
            }

            audioClient = client;
            return true;
        }
        catch (Exception ex)
        {
            error = ex.Message;
            return false;
        }
        finally
        {
            SafeReleaseCom(asyncOp);
            Marshal.FreeHGlobal(paramsPtr);
        }
    }

    public static byte[] EncodeMonoPcm16Wav(float[] monoSamples, int sampleRate)
    {
        var dataSize = monoSamples.Length * 2;
        using var ms = new MemoryStream(44 + dataSize);
        using var bw = new BinaryWriter(ms);
        bw.Write("RIFF"u8);
        bw.Write(36 + dataSize);
        bw.Write("WAVE"u8);
        bw.Write("fmt "u8);
        bw.Write(16);
        bw.Write((short)1); // PCM
        bw.Write((short)1); // Mono
        bw.Write(sampleRate);
        bw.Write(sampleRate * 2);
        bw.Write((short)2);
        bw.Write((short)16);
        bw.Write("data"u8);
        bw.Write(dataSize);

        for (var i = 0; i < monoSamples.Length; i++)
        {
            var clamped = Math.Clamp(monoSamples[i], -1f, 1f);
            bw.Write((short)Math.Round(clamped * 32767f));
        }
        return ms.ToArray();
    }

    private static void PruneOldTempCaptures(string dir)
    {
        try
        {
            var files = new DirectoryInfo(dir).GetFiles("live-chorus-*.wav")
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Skip(5)
                .ToList();
            foreach (var f in files)
            {
                try { f.Delete(); } catch { }
            }
        }
        catch
        {
            // Best-effort cleanup
        }
    }

    private static void SafeReleaseCom(object? comObj)
    {
        if (comObj is not null && Marshal.IsComObject(comObj))
        {
            try { Marshal.ReleaseComObject(comObj); } catch { }
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        RequestStop();
        _cts?.Dispose();
    }

    // ─── Windows Core Audio & Process Loopback Interop ───────────────────────────

    [DllImport("Mmdevapi.dll", ExactSpelling = true, PreserveSig = true)]
    private static extern int ActivateAudioInterfaceAsync(
        [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
        [In] ref Guid riid,
        [In] ref PropVariantBlob activationParams,
        IActivateAudioInterfaceCompletionHandler completionHandler,
        out IActivateAudioInterfaceAsyncOperation activationOperation);

    [StructLayout(LayoutKind.Sequential)]
    private struct AudioClientActivationParams
    {
        public int ActivationType;
        public uint TargetProcessId;
        public int ProcessLoopbackMode;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Blob
    {
        public uint cbSize;
        public IntPtr pBlobData;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PropVariantBlob
    {
        public ushort vt;
        public ushort wReserved1;
        public ushort wReserved2;
        public ushort wReserved3;
        public Blob blob;
    }

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct WaveFormatEx
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public int nSamplesPerSec;
        public int nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    private sealed class ActivateCompletionHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject, IDisposable
    {
        private readonly ManualResetEventSlim _done = new(false);
        public int ActivateHr { get; private set; } = -1;
        public object? ActivatedInterface { get; private set; }

        public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation)
        {
            try
            {
                var hr = activateOperation.GetActivateResult(out var activateResult, out var activated);
                ActivateHr = hr != 0 ? hr : activateResult;
                ActivatedInterface = activated;
            }
            catch (Exception ex)
            {
                ActivateHr = ex.HResult;
            }
            finally
            {
                try { _done.Set(); } catch { }
            }
            return 0;
        }

        public bool Wait(TimeSpan timeout) => _done.Wait(timeout);

        public void Dispose() => _done.Dispose();
    }

    [ComImport]
    [Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAgileObject
    {
    }

    [ComImport]
    [Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IActivateAudioInterfaceAsyncOperation
    {
        [PreserveSig]
        int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object? activatedInterface);
    }

    [ComImport]
    [Guid("41D949AB-9862-444A-80F6-C261334DA5EB")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IActivateAudioInterfaceCompletionHandler
    {
        [PreserveSig]
        int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport]
    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig]
        int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr ppDevices);

        [PreserveSig]
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppEndpoint);
    }

    [ComImport]
    [Guid("D666063F-1587-4E43-81F1-B948E807363F")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig]
        int Activate(
            ref Guid iid,
            int dwClsCtx,
            IntPtr pActivationParams,
            [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [ComImport]
    [Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioClient
    {
        [PreserveSig]
        int Initialize(int shareMode, uint streamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr audioSessionGuid);

        [PreserveSig]
        int GetBufferSize(out uint pNumBufferFrames);

        [PreserveSig]
        int GetStreamLatency(out long phnsLatency);

        [PreserveSig]
        int GetCurrentPadding(out uint pNumPaddingFrames);

        [PreserveSig]
        int IsFormatSupported(int shareMode, IntPtr pFormat, out IntPtr ppClosestMatch);

        [PreserveSig]
        int GetMixFormat(out IntPtr ppDeviceFormat);

        [PreserveSig]
        int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);

        [PreserveSig]
        int Start();

        [PreserveSig]
        int Stop();

        [PreserveSig]
        int Reset();

        [PreserveSig]
        int SetEventHandle(IntPtr eventHandle);

        [PreserveSig]
        int GetService(ref Guid riid, [MarshalAs(UnmanagedType.IUnknown)] out object ppv);
    }

    [ComImport]
    [Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioCaptureClient
    {
        [PreserveSig]
        int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);

        [PreserveSig]
        int ReleaseBuffer(uint numFramesRead);

        [PreserveSig]
        int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }
}
