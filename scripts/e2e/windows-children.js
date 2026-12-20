// Windows Script Host. Read only the direct children, even after the parent exits.
var rootPid = Number(WScript.Arguments.Item(0));
if (!(rootPid > 0)) WScript.Quit(2);
var service = GetObject('winmgmts:root\\cimv2');
var rows = service.ExecQuery('SELECT ProcessId FROM Win32_Process WHERE ParentProcessId=' + rootPid);
for (var items = new Enumerator(rows); !items.atEnd(); items.moveNext()) {
  WScript.Echo(items.item().ProcessId);
}
