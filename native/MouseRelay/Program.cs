using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Threading;

namespace BossMousePilot
{
    [StructLayout(LayoutKind.Sequential)]
    internal struct POINT
    {
        public int X;
        public int Y;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct RECT
    {
        public int Left;
        public int Top;
        public int Right;
        public int Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Explicit)]
    internal struct INPUTUNION
    {
        [FieldOffset(0)]
        public MOUSEINPUT mi;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    internal sealed class RelayException : Exception
    {
        public readonly string Code;

        public RelayException(string code, string message) : base(message)
        {
            Code = code;
        }
    }

    internal static class Program
    {
        private const uint INPUT_MOUSE = 0;
        private const uint MOUSEEVENTF_MOVE = 0x0001;
        private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
        private const uint MOUSEEVENTF_LEFTUP = 0x0004;
        private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
        private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetCursorPos(out POINT point);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool GetClientRect(IntPtr hwnd, out RECT rect);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);

        [DllImport("user32.dll")]
        private static extern int GetSystemMetrics(int index);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint count, INPUT[] inputs, int size);

        private static int ParseInt(string text, string name, int min, int max)
        {
            int value;
            if (!Int32.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value) || value < min || value > max)
                throw new RelayException("INVALID_ARGUMENT", "invalid " + name);
            return value;
        }

        private static long ParseHandle(string text)
        {
            long value;
            if (!Int64.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out value) || value <= 0)
                throw new RelayException("INVALID_ARGUMENT", "invalid window handle");
            return value;
        }

        private static string StateLine()
        {
            POINT cursor;
            if (!GetCursorPos(out cursor)) throw new RelayException("CURSOR_UNAVAILABLE", "cannot read cursor position");

            IntPtr hwnd = GetForegroundWindow();
            RECT clientRect;
            if (!GetClientRect(hwnd, out clientRect)) throw new RelayException("WINDOW_UNAVAILABLE", "cannot read client rectangle");
            POINT clientOrigin = new POINT();
            clientOrigin.X = 0;
            clientOrigin.Y = 0;
            if (!ClientToScreen(hwnd, ref clientOrigin)) throw new RelayException("WINDOW_UNAVAILABLE", "cannot map client origin");

            int left = GetSystemMetrics(76);
            int top = GetSystemMetrics(77);
            int width = GetSystemMetrics(78);
            int height = GetSystemMetrics(79);
            if (width <= 0 || height <= 0)
            {
                left = 0;
                top = 0;
                width = GetSystemMetrics(0);
                height = GetSystemMetrics(1);
            }
            if (width <= 0) width = 2;
            if (height <= 0) height = 2;

            return String.Join("\t", new string[]
            {
                "OK", "state",
                cursor.X.ToString(CultureInfo.InvariantCulture),
                cursor.Y.ToString(CultureInfo.InvariantCulture),
                left.ToString(CultureInfo.InvariantCulture),
                top.ToString(CultureInfo.InvariantCulture),
                width.ToString(CultureInfo.InvariantCulture),
                height.ToString(CultureInfo.InvariantCulture),
                hwnd.ToInt64().ToString(CultureInfo.InvariantCulture),
                (clientOrigin.X - clientRect.Left).ToString(CultureInfo.InvariantCulture),
                (clientOrigin.Y - clientRect.Top).ToString(CultureInfo.InvariantCulture),
                (clientRect.Right - clientRect.Left).ToString(CultureInfo.InvariantCulture),
                (clientRect.Bottom - clientRect.Top).ToString(CultureInfo.InvariantCulture)
            });
        }

        private static void RequireForeground(long expectedHwnd)
        {
            if (GetForegroundWindow().ToInt64() != expectedHwnd)
                throw new RelayException("FOREGROUND_MISMATCH", "foreground window changed");
        }

        private static uint SendMouseClick(uint flags)
        {
            INPUT[] inputs = new INPUT[1];
            inputs[0].type = INPUT_MOUSE;
            inputs[0].u.mi.dx = 0;
            inputs[0].u.mi.dy = 0;
            inputs[0].u.mi.mouseData = 0;
            inputs[0].u.mi.dwFlags = flags;
            inputs[0].u.mi.time = 0;
            inputs[0].u.mi.dwExtraInfo = IntPtr.Zero;
            return SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
        }

        private static void Move(string[] tokens)
        {
            if (tokens.Length < 5 || ((tokens.Length - 3) % 2) != 0)
                throw new RelayException("INVALID_ARGUMENT", "move requires points");
            int count = (tokens.Length - 3) / 2;
            if (count < 2 || count > 400) throw new RelayException("INVALID_ARGUMENT", "point count out of range");
            long expectedHwnd = ParseHandle(tokens[1]);
            int intervalMs = ParseInt(tokens[2], "interval", 1, 100);
            int[] xs = new int[count];
            int[] ys = new int[count];
            for (int i = 0; i < count; i++)
            {
                xs[i] = ParseInt(tokens[3 + i * 2], "x", -100000, 100000);
                ys[i] = ParseInt(tokens[4 + i * 2], "y", -100000, 100000);
            }

            int left = GetSystemMetrics(76);
            int top = GetSystemMetrics(77);
            int width = GetSystemMetrics(78);
            int height = GetSystemMetrics(79);
            if (width <= 1 || height <= 1)
            {
                left = 0;
                top = 0;
                width = GetSystemMetrics(0);
                height = GetSystemMetrics(1);
            }
            if (width < 2) width = 2;
            if (height < 2) height = 2;

            for (int i = 0; i < count; i++)
            {
                RequireForeground(expectedHwnd);
                int nx = (int)Math.Round((xs[i] - left) * 65535.0 / (width - 1));
                int ny = (int)Math.Round((ys[i] - top) * 65535.0 / (height - 1));
                if (nx < 0) nx = 0;
                if (nx > 65535) nx = 65535;
                if (ny < 0) ny = 0;
                if (ny > 65535) ny = 65535;

                INPUT[] inputs = new INPUT[1];
                inputs[0].type = INPUT_MOUSE;
                inputs[0].u.mi.dx = nx;
                inputs[0].u.mi.dy = ny;
                inputs[0].u.mi.mouseData = 0;
                inputs[0].u.mi.dwFlags = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;
                inputs[0].u.mi.time = 0;
                inputs[0].u.mi.dwExtraInfo = IntPtr.Zero;
                if (SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT))) != 1)
                    throw new RelayException("INPUT_FAILED", "SendInput rejected movement");
                if (i < count - 1) Thread.Sleep(intervalMs);
            }
            Console.WriteLine(StateLine());
        }

        private static void Click(string[] tokens)
        {
            if (tokens.Length != 5) throw new RelayException("INVALID_ARGUMENT", "click requires four arguments");
            long expectedHwnd = ParseHandle(tokens[1]);
            int x = ParseInt(tokens[2], "x", -100000, 100000);
            int y = ParseInt(tokens[3], "y", -100000, 100000);
            int tolerance = ParseInt(tokens[4], "tolerance", 1, 30);
            RequireForeground(expectedHwnd);
            POINT cursor;
            if (!GetCursorPos(out cursor)) throw new RelayException("CURSOR_UNAVAILABLE", "cannot read cursor position");
            if (Math.Abs(cursor.X - x) > tolerance || Math.Abs(cursor.Y - y) > tolerance)
                throw new RelayException("CURSOR_MISMATCH", "cursor is not at validation point");

            if (SendMouseClick(MOUSEEVENTF_LEFTDOWN) != 1)
                throw new RelayException("INPUT_FAILED", "SendInput rejected left button down");
            Thread.Sleep(32);
            if (SendMouseClick(MOUSEEVENTF_LEFTUP) != 1)
            {
                SendMouseClick(MOUSEEVENTF_LEFTUP);
                throw new RelayException("INPUT_FAILED", "SendInput rejected left button up");
            }
            Console.WriteLine("OK\tclicked");
        }

        private static void Dispatch(string line)
        {
            string[] tokens = line.Split('\t');
            if (tokens.Length == 0) throw new RelayException("UNKNOWN_COMMAND", "unknown command");
            if (tokens[0] == "PING")
            {
                if (tokens.Length != 1) throw new RelayException("INVALID_ARGUMENT", "ping takes no arguments");
                Console.WriteLine("OK\tpong");
            }
            else if (tokens[0] == "STATE")
            {
                if (tokens.Length != 1) throw new RelayException("INVALID_ARGUMENT", "state takes no arguments");
                Console.WriteLine(StateLine());
            }
            else if (tokens[0] == "MOVE")
            {
                Move(tokens);
            }
            else if (tokens[0] == "CLICK")
            {
                Click(tokens);
            }
            else
            {
                throw new RelayException("UNKNOWN_COMMAND", "unknown command");
            }
        }

        private static int Main(string[] args)
        {
            try
            {
                SetProcessDPIAware();
            }
            catch
            {
                // Older Windows versions may not expose this API; coordinates still follow the active desktop.
            }

            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                try
                {
                    Dispatch(line);
                }
                catch (RelayException error)
                {
                    Console.WriteLine("ERR\t" + error.Code + "\t" + error.Message.Replace("\r", " ").Replace("\n", " "));
                }
                catch
                {
                    Console.WriteLine("ERR\tINTERNAL\tnative relay failed");
                }
                Console.Out.Flush();
            }
            return 0;
        }
    }
}
