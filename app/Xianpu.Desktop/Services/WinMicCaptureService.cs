using System.Runtime.InteropServices;

namespace Xianpu.Desktop.Services;

public sealed record MicInputDeviceInfo(int DeviceId, string Name);

/// <summary>
/// Zero-dependency Windows native microphone / audio-interface PCM capture built directly on winmm.dll (waveIn*).
/// Captures 44.1 kHz 16-bit Mono PCM into a lock-protected circular float buffer for real-time guitar tuning.
/// </summary>
internal sealed class WinMicCaptureService : IDisposable
{
    public const int SampleRate = 44100;
    private const int Channels = 1;
    private const int BitsPerSample = 16;
    private const int BufferCount = 4;
    private const int SamplesPerBuffer = 2048; // ~46ms per chunk
    private const int RingCapacity = 8192;

    private const int CallbackFunction = 0x00030000;
    private const int WimData = 0x3C0;
    private const int WaveMapper = -1;

    private delegate void WaveInProc(IntPtr hwi, uint uMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2);

    [StructLayout(LayoutKind.Sequential)]
    private struct WaveFormatEx
    {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WaveHdr
    {
        public IntPtr lpData;
        public uint dwBufferLength;
        public uint dwBytesRecorded;
        public IntPtr dwUser;
        public uint dwFlags;
        public uint dwLoops;
        public IntPtr lpNext;
        public IntPtr reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WaveInCapsW
    {
        public ushort wMid;
        public ushort wPid;
        public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)]
        public string szPname;
        public uint dwFormats;
        public ushort wChannels;
        public ushort wReserved1;
    }

    [DllImport("winmm.dll")]
    private static extern uint waveInGetNumDevs();

    [DllImport("winmm.dll", CharSet = CharSet.Unicode)]
    private static extern int waveInGetDevCaps(IntPtr uDeviceID, ref WaveInCapsW pwic, uint cbwic);

    [DllImport("winmm.dll")]
    private static extern int waveInOpen(out IntPtr lphWaveIn, int uDeviceID, ref WaveFormatEx lpFormat, WaveInProc dwCallback, IntPtr dwInstance, uint dwFlags);

    [DllImport("winmm.dll")]
    private static extern int waveInPrepareHeader(IntPtr hWaveIn, IntPtr lpWaveInHdr, uint uSize);

    [DllImport("winmm.dll")]
    private static extern int waveInUnprepareHeader(IntPtr hWaveIn, IntPtr lpWaveInHdr, uint uSize);

    [DllImport("winmm.dll")]
    private static extern int waveInAddBuffer(IntPtr hWaveIn, IntPtr lpWaveInHdr, uint uSize);

    [DllImport("winmm.dll")]
    private static extern int waveInStart(IntPtr hWaveIn);

    [DllImport("winmm.dll")]
    private static extern int waveInReset(IntPtr hWaveIn);

    [DllImport("winmm.dll")]
    private static extern int waveInClose(IntPtr hWaveIn);

    private readonly object _ringLock = new();
    private readonly float[] _ring = new float[RingCapacity];
    private int _ringWritePos;
    private int _ringCount;

    private readonly WaveInProc _callbackDelegate;
    private IntPtr _hWaveIn = IntPtr.Zero;
    private readonly byte[][] _buffers = new byte[BufferCount][];
    private readonly GCHandle[] _bufferHandles = new GCHandle[BufferCount];
    private readonly IntPtr[] _headerPtrs = new IntPtr[BufferCount];
    private volatile bool _running;
    private volatile bool _stopping;
    private bool _disposed;

    public bool IsRunning => _running;

    public WinMicCaptureService()
    {
        // Keep delegate rooted on instance so GC never collects it while winmm holds its function pointer
        _callbackDelegate = OnWaveInMessage;
    }

    public static List<MicInputDeviceInfo> ListInputDevices()
    {
        var list = new List<MicInputDeviceInfo> { new(WaveMapper, "系统默认麦克风 / 声卡输入") };
        try
        {
            var count = (int)waveInGetNumDevs();
            var capsSize = (uint)Marshal.SizeOf<WaveInCapsW>();
            for (var i = 0; i < count; i++)
            {
                var caps = new WaveInCapsW();
                if (waveInGetDevCaps(new IntPtr(i), ref caps, capsSize) == 0 && !string.IsNullOrWhiteSpace(caps.szPname))
                    list.Add(new MicInputDeviceInfo(i, caps.szPname.Trim()));
            }
        }
        catch
        {
            // Ignore enumeration failure on headless systems
        }
        return list;
    }

    public bool TryStart(int deviceId, out string? errorMessage)
    {
        errorMessage = null;
        if (_disposed)
        {
            errorMessage = "录音服务已释放。";
            return false;
        }

        Stop();

        if (waveInGetNumDevs() == 0)
        {
            errorMessage = "未检测到可用的麦克风或音频输入设备（请检查系统声音输入设置或插好外置声卡）。";
            return false;
        }

        lock (_ringLock)
        {
            Array.Clear(_ring);
            _ringWritePos = 0;
            _ringCount = 0;
        }

        var fmt = new WaveFormatEx
        {
            wFormatTag = 1, // WAVE_FORMAT_PCM
            nChannels = Channels,
            nSamplesPerSec = SampleRate,
            wBitsPerSample = BitsPerSample,
            nBlockAlign = Channels * (BitsPerSample / 8),
            nAvgBytesPerSec = SampleRate * Channels * (BitsPerSample / 8),
            cbSize = 0
        };

        var openRes = waveInOpen(out _hWaveIn, deviceId, ref fmt, _callbackDelegate, IntPtr.Zero, CallbackFunction);
        if (openRes != 0 || _hWaveIn == IntPtr.Zero)
        {
            _hWaveIn = IntPtr.Zero;
            errorMessage = $"无法打开录音设备（winmm 错误码 {openRes}），请检查 Windows 麦克风隐私权限或是否被其他程序独占。";
            return false;
        }

        _stopping = false;
        var hdrSize = (uint)Marshal.SizeOf<WaveHdr>();
        var byteLen = SamplesPerBuffer * (BitsPerSample / 8);

        try
        {
            for (var i = 0; i < BufferCount; i++)
            {
                _buffers[i] = new byte[byteLen];
                _bufferHandles[i] = GCHandle.Alloc(_buffers[i], GCHandleType.Pinned);

                var hdr = new WaveHdr
                {
                    lpData = _bufferHandles[i].AddrOfPinnedObject(),
                    dwBufferLength = (uint)byteLen,
                    dwUser = new IntPtr(i)
                };
                var hdrPtr = Marshal.AllocHGlobal((int)hdrSize);
                Marshal.StructureToPtr(hdr, hdrPtr, false);
                _headerPtrs[i] = hdrPtr;

                if (waveInPrepareHeader(_hWaveIn, hdrPtr, hdrSize) != 0 ||
                    waveInAddBuffer(_hWaveIn, hdrPtr, hdrSize) != 0)
                {
                    throw new InvalidOperationException("初始化音频采集缓冲区失败。");
                }
            }

            var startRes = waveInStart(_hWaveIn);
            if (startRes != 0)
                throw new InvalidOperationException($"启动实时录音失败（winmm 错误码 {startRes}）。");

            _running = true;
            return true;
        }
        catch (Exception ex)
        {
            Stop();
            errorMessage = ex.Message;
            return false;
        }
    }

    private void OnWaveInMessage(IntPtr hwi, uint uMsg, IntPtr dwInstance, IntPtr dwParam1, IntPtr dwParam2)
    {
        if (uMsg != WimData || _stopping || dwParam1 == IntPtr.Zero)
            return;

        try
        {
            var hdr = Marshal.PtrToStructure<WaveHdr>(dwParam1);
            var bufIdx = hdr.dwUser.ToInt32();
            if (bufIdx is >= 0 and < BufferCount && hdr.dwBytesRecorded >= 2)
            {
                var bytes = _buffers[bufIdx];
                var sampleCount = Math.Min((int)(hdr.dwBytesRecorded / 2), bytes.Length / 2);
                lock (_ringLock)
                {
                    for (var i = 0; i < sampleCount; i++)
                    {
                        var pcm16 = (short)(bytes[i * 2] | (bytes[i * 2 + 1] << 8));
                        _ring[_ringWritePos] = pcm16 / 32768f;
                        _ringWritePos = (_ringWritePos + 1) % RingCapacity;
                        if (_ringCount < RingCapacity) _ringCount++;
                    }
                }
            }

            if (!_stopping && hwi != IntPtr.Zero)
                waveInAddBuffer(hwi, dwParam1, (uint)Marshal.SizeOf<WaveHdr>());
        }
        catch
        {
            // Never throw across native audio callback boundary
        }
    }

    public int CopyLatestSamples(float[] destination)
    {
        lock (_ringLock)
        {
            var available = Math.Min(_ringCount, destination.Length);
            if (available == 0) return 0;

            var start = (_ringWritePos - available + RingCapacity) % RingCapacity;
            var firstChunk = Math.Min(available, RingCapacity - start);
            Array.Copy(_ring, start, destination, 0, firstChunk);
            if (firstChunk < available)
                Array.Copy(_ring, 0, destination, firstChunk, available - firstChunk);
            return available;
        }
    }

    public void Stop()
    {
        _stopping = true;
        _running = false;

        var h = _hWaveIn;
        _hWaveIn = IntPtr.Zero;
        if (h != IntPtr.Zero)
        {
            try { waveInReset(h); } catch { }
            var hdrSize = (uint)Marshal.SizeOf<WaveHdr>();
            for (var i = 0; i < BufferCount; i++)
            {
                if (_headerPtrs[i] != IntPtr.Zero)
                {
                    try { waveInUnprepareHeader(h, _headerPtrs[i], hdrSize); } catch { }
                    Marshal.FreeHGlobal(_headerPtrs[i]);
                    _headerPtrs[i] = IntPtr.Zero;
                }
                if (_bufferHandles[i].IsAllocated)
                    _bufferHandles[i].Free();
            }
            try { waveInClose(h); } catch { }
        }
        else
        {
            for (var i = 0; i < BufferCount; i++)
            {
                if (_headerPtrs[i] != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(_headerPtrs[i]);
                    _headerPtrs[i] = IntPtr.Zero;
                }
                if (_bufferHandles[i].IsAllocated)
                    _bufferHandles[i].Free();
            }
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        Stop();
    }
}
