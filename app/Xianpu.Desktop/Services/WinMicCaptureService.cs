using System.Buffers.Binary;
using NAudio.Wave;

namespace Xianpu.Desktop.Services;

public sealed record MicInputDeviceInfo(int DeviceId, string Name);

internal sealed class WinMicCaptureService : IDisposable
{
    public const int SampleRate = 44100;
    private const int RingCapacity = 8192;
    private const int DefaultDevice = -1;

    private readonly object _ringLock = new();
    private readonly float[] _ring = new float[RingCapacity];
    private int _ringWritePos;
    private int _ringCount;
    private volatile WaveIn? _capture;
    private volatile bool _running;
    private bool _disposed;

    public bool IsRunning => _running;

    public static List<MicInputDeviceInfo> ListInputDevices()
    {
        var devices = new List<MicInputDeviceInfo> { new(DefaultDevice, "系统默认麦克风 / 声卡输入") };
        try
        {
            for (var i = 0; i < WaveIn.DeviceCount; i++)
            {
                var name = WaveIn.GetCapabilities(i).ProductName;
                if (!string.IsNullOrWhiteSpace(name))
                    devices.Add(new(i, name.Trim()));
            }
        }
        catch (NAudio.MmException)
        {
            // Device enumeration may fail while an input is being disconnected.
        }
        return devices;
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
        try
        {
            if (WaveIn.DeviceCount == 0)
            {
                errorMessage = "未检测到可用的麦克风或音频输入设备。";
                return false;
            }

            var capture = new WaveIn
            {
                DeviceNumber = deviceId,
                WaveFormat = new WaveFormat(SampleRate, 16, 1),
                BufferMilliseconds = 46,
                NumberOfBuffers = 4
            };
            capture.DataAvailable += OnDataAvailable;
            capture.RecordingStopped += OnRecordingStopped;
            lock (_ringLock)
            {
                _ringCount = 0;
                _ringWritePos = 0;
                _capture = capture;
                _running = true;
            }
            capture.StartRecording();
            return true;
        }
        catch (Exception ex)
        {
            Stop();
            errorMessage = $"无法启动麦克风采集：{ex.Message}";
            return false;
        }
    }

    private void OnDataAvailable(object? sender, WaveInEventArgs e)
    {
        lock (_ringLock)
        {
            if (!ReferenceEquals(sender, _capture) || !_running)
                return;

            var bytes = e.Buffer.AsSpan(0, e.BytesRecorded);
            for (var offset = 0; offset + 1 < bytes.Length; offset += 2)
            {
                _ring[_ringWritePos] = BinaryPrimitives.ReadInt16LittleEndian(bytes[offset..]) / 32768f;
                _ringWritePos = (_ringWritePos + 1) % RingCapacity;
                _ringCount = Math.Min(RingCapacity, _ringCount + 1);
            }
        }
    }

    private void OnRecordingStopped(object? sender, StoppedEventArgs e)
    {
        lock (_ringLock)
        {
            if (ReferenceEquals(sender, _capture))
                _running = false;
        }
    }

    public int CopyLatestSamples(float[] destination)
    {
        lock (_ringLock)
        {
            var available = Math.Min(_ringCount, destination.Length);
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
        WaveIn? capture;
        lock (_ringLock)
        {
            capture = _capture;
            _capture = null;
            _running = false;
        }
        if (capture is null)
            return;

        capture.DataAvailable -= OnDataAvailable;
        capture.RecordingStopped -= OnRecordingStopped;
        try { capture.Dispose(); }
        catch (NAudio.MmException) { }
    }

    public void Dispose()
    {
        _disposed = true;
        Stop();
    }
}
