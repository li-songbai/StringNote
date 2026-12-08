using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace Xianpu.Desktop.Services;

/// <summary>
/// Zero-dependency Windows native PCM playback engine built directly on winmm.dll (waveOut*).
/// Keeps a dedicated 44.1 kHz 16-bit Stereo HWAVEOUT stream per player instance, eliminating
/// winmm PlaySound(SND_MEMORY|SND_ASYNC) single-slot session teardown stalls, mono/stereo
/// re-negotiation drops, and cross-instance contention during rapid note triggers or tone switches.
/// </summary>
internal sealed class WinWaveOutPlayer : IDisposable
{
    private const int TargetSampleRate = 44100;
    private const ushort TargetChannels = 2;
    private const ushort TargetBitsPerSample = 16;
    private const int WaveMapper = -1;
    private const uint CallbackNull = 0x00000000;
    private const int MmSysErrNoError = 0;
    private const uint TimeMs = 0x0001;
    private const uint TimeSamples = 0x0002;
    private const uint TimeBytes = 0x0004;
    private const uint WhdrDone = 0x00000001;
    private const uint WhdrBeginLoop = 0x00000004;
    private const uint WhdrEndLoop = 0x00000008;

    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct MmTime
    {
        public uint wType;
        public uint value;
        public uint pad;
    }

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

    [DllImport("winmm.dll")]
    private static extern int waveOutOpen(
        out IntPtr phwo,
        int uDeviceID,
        ref WaveFormatEx pwfx,
        IntPtr dwCallback,
        IntPtr dwInstance,
        uint fdwOpen);

    [DllImport("winmm.dll")]
    private static extern int waveOutPrepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

    [DllImport("winmm.dll")]
    private static extern int waveOutUnprepareHeader(IntPtr hwo, IntPtr pwh, uint cbwh);

    [DllImport("winmm.dll")]
    private static extern int waveOutWrite(IntPtr hwo, IntPtr pwh, uint cbwh);

    [DllImport("winmm.dll")]
    private static extern int waveOutReset(IntPtr hwo);

    [DllImport("winmm.dll")]
    private static extern int waveOutClose(IntPtr hwo);

    [DllImport("winmm.dll")]
    private static extern int waveOutGetPosition(IntPtr hwo, ref MmTime pmmt, uint cbmmt);

    private readonly object _lock = new();
    private IntPtr _hWaveOut = IntPtr.Zero;
    private IntPtr _activeHdrPtr = IntPtr.Zero;
    private byte[]? _activePcm;
    private GCHandle _activePcmHandle;
    private IntPtr _queuedLoopHdrPtr = IntPtr.Zero;
    private byte[]? _queuedLoopPcm;
    private GCHandle _queuedLoopPcmHandle;
    private double _startOffsetMs;
    private bool _disposed;

    /// <summary>
    /// Plays an in-memory 44.1 kHz 16-bit PCM WAV (mono or stereo) on the persistent waveOut device.
    /// Applies independent software PCM gain scaling (avoiding process-wide Windows WASAPI waveOutSetVolume crosstalk)
    /// and optional millisecond seek offset so live volume changes mid-playback stay locked to the hardware clock.
    /// When <paramref name="loop"/> is true, loops the buffer seamlessly in hardware via WHDR_BEGINLOOP|WHDR_ENDLOOP.
    /// Returns true if successfully queued to waveOut; returns false if waveOut is unavailable so caller may fall back.
    /// </summary>
    public bool TryPlayWav(byte[] wav, bool loop = false, double gain = 1.0, double startOffsetMs = 0.0)
    {
        if (!TryExtractStereoPcm16(wav, out var stereoPcm) || stereoPcm.Length == 0)
            return false;

        var effectiveOffsetMs = 0.0;
        if (!loop && startOffsetMs > 0.5)
        {
            const int bytesPerFrame = TargetChannels * (TargetBitsPerSample / 8); // 4 bytes
            var totalFrames = stereoPcm.Length / bytesPerFrame;
            var startFrame = (int)Math.Round(startOffsetMs * TargetSampleRate / 1000.0);
            if (startFrame >= totalFrames - 16)
                return true;
            if (startFrame > 0)
            {
                var startByte = startFrame * bytesPerFrame;
                var remainingBytes = stereoPcm.Length - startByte;
                var sliced = new byte[remainingBytes];
                Buffer.BlockCopy(stereoPcm, startByte, sliced, 0, remainingBytes);
                stereoPcm = sliced;
                effectiveOffsetMs = startFrame * 1000.0 / TargetSampleRate;
            }
        }

        var clampedGain = Math.Clamp(gain, 0.0, 1.5);
        if (Math.Abs(clampedGain - 1.0) > 0.001)
            ApplyPcm16GainInPlace(stereoPcm, clampedGain);

        lock (_lock)
        {
            if (_disposed)
                return true;

            for (var attempt = 0; attempt < 2; attempt++)
            {
                if (!EnsureDeviceOpenLocked())
                    return false;

                try
                {
                    StopAndReleaseActiveBufferLocked(forceReset: loop || effectiveOffsetMs > 0.0);

                    var hdrSize = (uint)Marshal.SizeOf<WaveHdr>();
                    var handle = GCHandle.Alloc(stereoPcm, GCHandleType.Pinned);
                    var hdrPtr = Marshal.AllocHGlobal((int)hdrSize);
                    try
                    {
                        var hdr = new WaveHdr
                        {
                            lpData = handle.AddrOfPinnedObject(),
                            dwBufferLength = (uint)stereoPcm.Length,
                            dwFlags = loop ? (WhdrBeginLoop | WhdrEndLoop) : 0u,
                            dwLoops = loop ? uint.MaxValue : 0u
                        };
                        Marshal.StructureToPtr(hdr, hdrPtr, false);

                        var prepErr = waveOutPrepareHeader(_hWaveOut, hdrPtr, hdrSize);
                        if (prepErr != MmSysErrNoError)
                        {
                            Marshal.FreeHGlobal(hdrPtr);
                            handle.Free();
                            CloseDeviceLocked();
                            continue;
                        }

                        var writeErr = waveOutWrite(_hWaveOut, hdrPtr, hdrSize);
                        if (writeErr != MmSysErrNoError)
                        {
                            try { _ = waveOutReset(_hWaveOut); } catch { }
                            try { _ = waveOutUnprepareHeader(_hWaveOut, hdrPtr, hdrSize); } catch { }
                            Marshal.FreeHGlobal(hdrPtr);
                            handle.Free();
                            CloseDeviceLocked();
                            continue;
                        }

                        _activePcm = stereoPcm;
                        _activePcmHandle = handle;
                        _activeHdrPtr = hdrPtr;
                        _startOffsetMs = effectiveOffsetMs;
                        return true;
                    }
                    catch
                    {
                        if (hdrPtr != IntPtr.Zero)
                            Marshal.FreeHGlobal(hdrPtr);
                        if (handle.IsAllocated)
                            handle.Free();
                        CloseDeviceLocked();
                    }
                }
                catch
                {
                    CloseDeviceLocked();
                }
            }

            return false;
        }
    }

    /// <summary>
    /// Queues an optional one-shot intro WAV (e.g., 4-beat count-in or current-cycle remainder) immediately followed
    /// by a hardware-looping WAV on the same HWAVEOUT FIFO queue for 0.00ms sample-exact transitions and loops.
    /// </summary>
    public bool TryPlayIntroThenLoopWav(byte[]? introWav, byte[] loopWav, double startClockOffsetMs = 0.0)
    {
        if (introWav is null || introWav.Length <= 44)
            return TryPlayWav(loopWav, loop: true);

        if (!TryExtractStereoPcm16(introWav, out var introPcm) || introPcm.Length == 0)
            return TryPlayWav(loopWav, loop: true);

        if (!TryExtractStereoPcm16(loopWav, out var loopPcm) || loopPcm.Length == 0)
            return false;

        lock (_lock)
        {
            if (_disposed)
                return true;

            for (var attempt = 0; attempt < 2; attempt++)
            {
                if (!EnsureDeviceOpenLocked())
                    return false;

                try
                {
                    StopAndReleaseActiveBufferLocked(forceReset: true);

                    var hdrSize = (uint)Marshal.SizeOf<WaveHdr>();
                    var introHandle = GCHandle.Alloc(introPcm, GCHandleType.Pinned);
                    var loopHandle = GCHandle.Alloc(loopPcm, GCHandleType.Pinned);
                    var introHdrPtr = Marshal.AllocHGlobal((int)hdrSize);
                    var loopHdrPtr = Marshal.AllocHGlobal((int)hdrSize);
                    var introPrepared = false;
                    var loopPrepared = false;
                    try
                    {
                        var introHdr = new WaveHdr
                        {
                            lpData = introHandle.AddrOfPinnedObject(),
                            dwBufferLength = (uint)introPcm.Length,
                            dwFlags = 0u,
                            dwLoops = 0u
                        };
                        Marshal.StructureToPtr(introHdr, introHdrPtr, false);

                        var loopHdr = new WaveHdr
                        {
                            lpData = loopHandle.AddrOfPinnedObject(),
                            dwBufferLength = (uint)loopPcm.Length,
                            dwFlags = WhdrBeginLoop | WhdrEndLoop,
                            dwLoops = uint.MaxValue
                        };
                        Marshal.StructureToPtr(loopHdr, loopHdrPtr, false);

                        if (waveOutPrepareHeader(_hWaveOut, introHdrPtr, hdrSize) != MmSysErrNoError)
                            throw new InvalidOperationException("waveOutPrepareHeader(intro) failed");
                        introPrepared = true;

                        if (waveOutPrepareHeader(_hWaveOut, loopHdrPtr, hdrSize) != MmSysErrNoError)
                            throw new InvalidOperationException("waveOutPrepareHeader(loop) failed");
                        loopPrepared = true;

                        if (waveOutWrite(_hWaveOut, introHdrPtr, hdrSize) != MmSysErrNoError)
                            throw new InvalidOperationException("waveOutWrite(intro) failed");

                        if (waveOutWrite(_hWaveOut, loopHdrPtr, hdrSize) != MmSysErrNoError)
                            throw new InvalidOperationException("waveOutWrite(loop) failed");

                        _activePcm = introPcm;
                        _activePcmHandle = introHandle;
                        _activeHdrPtr = introHdrPtr;
                        _queuedLoopPcm = loopPcm;
                        _queuedLoopPcmHandle = loopHandle;
                        _queuedLoopHdrPtr = loopHdrPtr;
                        _startOffsetMs = Math.Max(0.0, startClockOffsetMs);
                        return true;
                    }
                    catch
                    {
                        try { _ = waveOutReset(_hWaveOut); } catch { }
                        if (loopPrepared)
                            try { _ = waveOutUnprepareHeader(_hWaveOut, loopHdrPtr, hdrSize); } catch { }
                        if (introPrepared)
                            try { _ = waveOutUnprepareHeader(_hWaveOut, introHdrPtr, hdrSize); } catch { }
                        if (loopHdrPtr != IntPtr.Zero) Marshal.FreeHGlobal(loopHdrPtr);
                        if (introHdrPtr != IntPtr.Zero) Marshal.FreeHGlobal(introHdrPtr);
                        if (loopHandle.IsAllocated) loopHandle.Free();
                        if (introHandle.IsAllocated) introHandle.Free();
                        CloseDeviceLocked();
                    }
                }
                catch
                {
                    CloseDeviceLocked();
                }
            }

            return false;
        }
    }

    internal static void ApplyPcm16GainInPlace(byte[] pcm16, double gain)
    {
        if (gain <= 0.0001)
        {
            Array.Clear(pcm16);
            return;
        }
        var sampleCount = pcm16.Length / 2;
        for (var i = 0; i < sampleCount; i++)
        {
            var offset = i * 2;
            var sample = BinaryPrimitives.ReadInt16LittleEndian(pcm16.AsSpan(offset, 2));
            var scaled = Math.Clamp((int)Math.Round(sample * gain), short.MinValue, short.MaxValue);
            BinaryPrimitives.WriteInt16LittleEndian(pcm16.AsSpan(offset, 2), (short)scaled);
        }
    }

    /// <summary>
    /// Queries the exact hardware playback clock of the active waveOut stream in milliseconds.
    /// Locks visual playhead cursors 1:1 to real audio output with zero buffer-prepare offset or drift.
    /// </summary>
    public bool TryGetPlaybackPositionMs(out double positionMs)
    {
        positionMs = 0.0;
        lock (_lock)
        {
            if (_disposed || _hWaveOut == IntPtr.Zero || _activeHdrPtr == IntPtr.Zero)
                return false;

            try
            {
                var mm = new MmTime { wType = TimeBytes };
                var err = waveOutGetPosition(_hWaveOut, ref mm, (uint)Marshal.SizeOf<MmTime>());
                if (err != MmSysErrNoError)
                    return false;

                if (mm.wType == TimeBytes)
                {
                    positionMs = _startOffsetMs + mm.value * 1000.0 / (TargetSampleRate * TargetChannels * (TargetBitsPerSample / 8));
                    return true;
                }
                if (mm.wType == TimeSamples)
                {
                    positionMs = _startOffsetMs + mm.value * 1000.0 / TargetSampleRate;
                    return true;
                }
                if (mm.wType == TimeMs)
                {
                    positionMs = _startOffsetMs + mm.value;
                    return true;
                }
                return false;
            }
            catch
            {
                return false;
            }
        }
    }

    public void Stop()
    {
        lock (_lock)
        {
            if (_hWaveOut == IntPtr.Zero)
                return;

            StopAndReleaseActiveBufferLocked(forceReset: true);
        }
    }

    public void Dispose()
    {
        lock (_lock)
        {
            if (_disposed)
                return;
            _disposed = true;
            CloseDeviceLocked();
        }
    }

    private bool EnsureDeviceOpenLocked()
    {
        if (_hWaveOut != IntPtr.Zero)
            return true;

        var fmt = new WaveFormatEx
        {
            wFormatTag = 1, // WAVE_FORMAT_PCM
            nChannels = TargetChannels,
            nSamplesPerSec = TargetSampleRate,
            wBitsPerSample = TargetBitsPerSample,
            nBlockAlign = (ushort)(TargetChannels * (TargetBitsPerSample / 8)),
            nAvgBytesPerSec = (uint)(TargetSampleRate * TargetChannels * (TargetBitsPerSample / 8)),
            cbSize = 0
        };

        try
        {
            var err = waveOutOpen(out var handle, WaveMapper, ref fmt, IntPtr.Zero, IntPtr.Zero, CallbackNull);
            if (err != MmSysErrNoError || handle == IntPtr.Zero)
                return false;

            _hWaveOut = handle;
            return true;
        }
        catch
        {
            _hWaveOut = IntPtr.Zero;
            return false;
        }
    }

    private void StopAndReleaseActiveBufferLocked(bool forceReset = false)
    {
        var needReset = forceReset || _queuedLoopHdrPtr != IntPtr.Zero;
        if (!needReset && _activeHdrPtr != IntPtr.Zero)
        {
            try
            {
                var curHdr = Marshal.PtrToStructure<WaveHdr>(_activeHdrPtr);
                needReset = (curHdr.dwFlags & WhdrDone) == 0;
            }
            catch
            {
                needReset = true;
            }
        }

        // Avoid calling waveOutReset on a freshly opened or already-completed idle stream,
        // which can trigger a 20-40ms WASAPI flush/fade-in that swallows short percussive clicks.
        if (needReset && _hWaveOut != IntPtr.Zero)
        {
            try { _ = waveOutReset(_hWaveOut); } catch { }
        }

        if (_queuedLoopHdrPtr != IntPtr.Zero)
        {
            if (_hWaveOut != IntPtr.Zero)
            {
                try { _ = waveOutUnprepareHeader(_hWaveOut, _queuedLoopHdrPtr, (uint)Marshal.SizeOf<WaveHdr>()); } catch { }
            }
            Marshal.FreeHGlobal(_queuedLoopHdrPtr);
            _queuedLoopHdrPtr = IntPtr.Zero;
        }

        if (_queuedLoopPcmHandle.IsAllocated)
            _queuedLoopPcmHandle.Free();
        _queuedLoopPcm = null;

        if (_activeHdrPtr != IntPtr.Zero)
        {
            if (_hWaveOut != IntPtr.Zero)
            {
                try { _ = waveOutUnprepareHeader(_hWaveOut, _activeHdrPtr, (uint)Marshal.SizeOf<WaveHdr>()); } catch { }
            }
            Marshal.FreeHGlobal(_activeHdrPtr);
            _activeHdrPtr = IntPtr.Zero;
        }

        if (_activePcmHandle.IsAllocated)
            _activePcmHandle.Free();
        _activePcm = null;
        _startOffsetMs = 0.0;
    }

    private void CloseDeviceLocked()
    {
        StopAndReleaseActiveBufferLocked(forceReset: true);
        if (_hWaveOut != IntPtr.Zero)
        {
            try { _ = waveOutClose(_hWaveOut); } catch { }
            _hWaveOut = IntPtr.Zero;
        }
    }

    internal static bool TryExtractStereoPcm16(byte[]? wav, out byte[] stereoPcm)
    {
        stereoPcm = [];
        if (wav is null || wav.Length < 44)
            return false;

        // Verify RIFF...WAVE signature
        if (wav[0] != (byte)'R' || wav[1] != (byte)'I' || wav[2] != (byte)'F' || wav[3] != (byte)'F' ||
            wav[8] != (byte)'W' || wav[9] != (byte)'A' || wav[10] != (byte)'V' || wav[11] != (byte)'E')
            return false;

        var formatTag = 0;
        var channels = 0;
        var sampleRate = 0;
        var bitsPerSample = 0;
        var dataOffset = -1;
        var dataLength = 0;

        var pos = 12;
        while (pos + 8 <= wav.Length)
        {
            var chunkId = BinaryPrimitives.ReadUInt32LittleEndian(wav.AsSpan(pos, 4));
            var chunkSize = (int)Math.Min((uint)(wav.Length - pos - 8), BinaryPrimitives.ReadUInt32LittleEndian(wav.AsSpan(pos + 4, 4)));
            var payloadStart = pos + 8;

            if (chunkId == 0x20746D66 && chunkSize >= 16) // "fmt "
            {
                formatTag = BinaryPrimitives.ReadUInt16LittleEndian(wav.AsSpan(payloadStart, 2));
                channels = BinaryPrimitives.ReadUInt16LittleEndian(wav.AsSpan(payloadStart + 2, 2));
                sampleRate = BinaryPrimitives.ReadInt32LittleEndian(wav.AsSpan(payloadStart + 4, 4));
                bitsPerSample = BinaryPrimitives.ReadUInt16LittleEndian(wav.AsSpan(payloadStart + 14, 2));
            }
            else if (chunkId == 0x61746164) // "data"
            {
                dataOffset = payloadStart;
                dataLength = chunkSize;
                break;
            }

            // Chunks are word-aligned (padded to even byte boundary)
            pos = payloadStart + chunkSize + (chunkSize & 1);
        }

        if (formatTag != 1 || bitsPerSample != TargetBitsPerSample || sampleRate != TargetSampleRate ||
            dataOffset < 0 || dataLength <= 0 || dataOffset + dataLength > wav.Length)
            return false;

        if (channels == 2)
        {
            var alignedLen = dataLength & ~3;
            if (alignedLen <= 0) return false;
            stereoPcm = new byte[alignedLen];
            Buffer.BlockCopy(wav, dataOffset, stereoPcm, 0, alignedLen);
            return true;
        }

        if (channels == 1)
        {
            var sampleCount = dataLength / 2;
            if (sampleCount <= 0) return false;
            stereoPcm = new byte[sampleCount * 4];
            for (var i = 0; i < sampleCount; i++)
            {
                var lo = wav[dataOffset + i * 2];
                var hi = wav[dataOffset + i * 2 + 1];
                var dst = i * 4;
                stereoPcm[dst] = lo;
                stereoPcm[dst + 1] = hi;
                stereoPcm[dst + 2] = lo;
                stereoPcm[dst + 3] = hi;
            }
            return true;
        }

        return false;
    }
}
