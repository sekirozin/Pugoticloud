//! Ajustes específicos do Windows para janelas auxiliares internas do Tauri/Tao
//! e do `tauri-plugin-single-instance`.
//!
//! Ambas criam janelas de evento (`"Tao Thread Event Target"` e `"{id}-sic"`)
//! como `WS_OVERLAPPED` em `(0,0)` com tamanho `0x0`, e depois trocam o estilo
//! para `WS_VISIBLE | WS_POPUP` sem `SWP_FRAMECHANGED`, sem `SetLayeredWindowAttributes`
//! e sem desativar a borda/arredondamento do DWM. No Windows 11, isso deixa um
//! contorno `16x16` visível no canto superior esquerdo da área de trabalho.

#[cfg(windows)]
mod win {
    use core::ffi::c_void;

    pub const TAO_EVENT_TARGET_CLASS: &str = "Tao Thread Event Target";

    pub const LWA_ALPHA: u32 = 0x0000_0002;
    pub const SWP_NOMOVE: u32 = 0x0002;
    pub const SWP_NOZORDER: u32 = 0x0004;
    pub const SWP_NOACTIVATE: u32 = 0x0010;
    pub const SWP_FRAMECHANGED: u32 = 0x0020;
    pub const SWP_NOOWNERZORDER: u32 = 0x0200;

    pub const DWMWA_NCRENDERING_POLICY: u32 = 2;
    pub const DWMNCRP_DISABLED: u32 = 1;
    pub const DWMWA_EXCLUDED_FROM_PEEK: u32 = 12;
    pub const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    pub const DWMWCP_DONOTROUND: u32 = 1;
    pub const DWMWA_BORDER_COLOR: u32 = 34;
    pub const DWMWA_COLOR_NONE: u32 = 0xFFFF_FFFE;

    #[cfg(test)]
    #[repr(C)]
    #[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetCurrentProcessId() -> u32;
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn EnumWindows(
            lp_enum_func: Option<unsafe extern "system" fn(*mut c_void, isize) -> i32>,
            l_param: isize,
        ) -> i32;
        pub fn GetWindowThreadProcessId(h_wnd: *mut c_void, lpdw_process_id: *mut u32) -> u32;
        pub fn GetClassNameW(h_wnd: *mut c_void, lp_class_name: *mut u16, n_max_count: i32) -> i32;
        pub fn SetLayeredWindowAttributes(
            h_wnd: *mut c_void,
            cr_key: u32,
            b_alpha: u8,
            dw_flags: u32,
        ) -> i32;
        pub fn SetWindowPos(
            h_wnd: *mut c_void,
            h_wnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        pub fn DwmSetWindowAttribute(
            h_wnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    pub unsafe fn suppress_helper_window(hwnd: *mut c_void) {
        // Mantém WS_VISIBLE para preservar WM_PAINT/WM_COPYDATA, zerando opacidade,
        // borda/arredondamento do DWM e o frame residual 16x16.
        let _ = SetLayeredWindowAttributes(hwnd, 0, 0, LWA_ALPHA);

        let nc_policy = DWMNCRP_DISABLED;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_NCRENDERING_POLICY,
            &nc_policy as *const _ as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let excluded: i32 = 1;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_EXCLUDED_FROM_PEEK,
            &excluded as *const _ as *const c_void,
            std::mem::size_of::<i32>() as u32,
        );
        let corner = DWMWCP_DONOTROUND;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );
        let border = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &border as *const _ as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );

        let _ = SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_NOOWNERZORDER,
        );
    }

    struct EnumCtx {
        current_pid: u32,
        single_instance_class: String,
        count: usize,
    }

    unsafe extern "system" fn enum_proc(hwnd: *mut c_void, l_param: isize) -> i32 {
        let ctx = &mut *(l_param as *mut EnumCtx);
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid != ctx.current_pid {
            return 1;
        }
        let mut buf = [0u16; 128];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len <= 0 {
            return 1;
        }
        let class_name = String::from_utf16_lossy(&buf[..len as usize]);
        if class_name == TAO_EVENT_TARGET_CLASS || class_name == ctx.single_instance_class {
            suppress_helper_window(hwnd);
            ctx.count += 1;
        }
        1
    }

    pub fn hide_helper_windows(app_identifier: &str) -> usize {
        let mut ctx = EnumCtx {
            current_pid: unsafe { GetCurrentProcessId() },
            single_instance_class: format!("{app_identifier}-sic"),
            count: 0,
        };
        unsafe {
            EnumWindows(Some(enum_proc), &mut ctx as *mut EnumCtx as isize);
        }
        ctx.count
    }
}

/// Remove o contorno `16x16` das janelas auxiliares internas pertencentes
/// apenas ao processo atual (`Tao Thread Event Target` e `{identifier}-sic`).
#[cfg(windows)]
pub fn hide_helper_windows(app_identifier: &str) -> usize {
    win::hide_helper_windows(app_identifier)
}

#[cfg(not(windows))]
pub fn hide_helper_windows(_app_identifier: &str) -> usize {
    0
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use core::ffi::c_void;

    const WS_OVERLAPPED: u32 = 0x0000_0000;
    const WS_POPUP: u32 = 0x8000_0000;
    const WS_VISIBLE: u32 = 0x1000_0000;
    const WS_EX_NOACTIVATE: u32 = 0x0800_0000;
    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    const WS_EX_LAYERED: u32 = 0x0008_0000;
    const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
    const GWL_STYLE: i32 = -16;

    #[repr(C)]
    struct WndClassExW {
        cb_size: u32,
        style: u32,
        lpfn_wnd_proc: Option<unsafe extern "system" fn(*mut c_void, u32, usize, isize) -> isize>,
        cb_cls_extra: i32,
        cb_wnd_extra: i32,
        h_instance: *mut c_void,
        h_icon: *mut c_void,
        h_cursor: *mut c_void,
        hbr_background: *mut c_void,
        lpsz_menu_name: *const u16,
        lpsz_class_name: *const u16,
        h_icon_sm: *mut c_void,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetModuleHandleW(lp_module_name: *const u16) -> *mut c_void;
    }

    #[link(name = "user32")]
    extern "system" {
        fn DefWindowProcW(h_wnd: *mut c_void, msg: u32, w_param: usize, l_param: isize) -> isize;
        fn RegisterClassExW(wc: *const WndClassExW) -> u16;
        fn CreateWindowExW(
            dw_ex_style: u32,
            lp_class_name: *const u16,
            lp_window_name: *const u16,
            dw_style: u32,
            x: i32,
            y: i32,
            n_width: i32,
            n_height: i32,
            h_wnd_parent: *mut c_void,
            h_menu: *mut c_void,
            h_instance: *mut c_void,
            lp_param: *mut c_void,
        ) -> *mut c_void;
        fn DestroyWindow(h_wnd: *mut c_void) -> i32;
        fn SetWindowLongPtrW(h_wnd: *mut c_void, n_index: i32, dw_new_long: isize) -> isize;
        fn IsWindowVisible(h_wnd: *mut c_void) -> i32;
        fn GetWindowRect(h_wnd: *mut c_void, lp_rect: *mut win::Rect) -> i32;
        fn GetLayeredWindowAttributes(
            h_wnd: *mut c_void,
            pcr_key: *mut u32,
            pb_alpha: *mut u8,
            pdw_flags: *mut u32,
        ) -> i32;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            h_wnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *mut c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    unsafe extern "system" fn wnd_proc(
        hwnd: *mut c_void,
        msg: u32,
        w_param: usize,
        l_param: isize,
    ) -> isize {
        DefWindowProcW(hwnd, msg, w_param, l_param)
    }

    unsafe fn criar_janela_auxiliar(classe: &str) -> *mut c_void {
        let class_name: Vec<u16> = classe.encode_utf16().chain(Some(0)).collect();
        let h_instance = GetModuleHandleW(std::ptr::null());
        let wc = WndClassExW {
            cb_size: std::mem::size_of::<WndClassExW>() as u32,
            style: 0,
            lpfn_wnd_proc: Some(wnd_proc),
            cb_cls_extra: 0,
            cb_wnd_extra: 0,
            h_instance,
            h_icon: std::ptr::null_mut(),
            h_cursor: std::ptr::null_mut(),
            hbr_background: std::ptr::null_mut(),
            lpsz_menu_name: std::ptr::null(),
            lpsz_class_name: class_name.as_ptr(),
            h_icon_sm: std::ptr::null_mut(),
        };
        RegisterClassExW(&wc);
        let hwnd = CreateWindowExW(
            WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_LAYERED | WS_EX_TOOLWINDOW,
            class_name.as_ptr(),
            std::ptr::null(),
            WS_OVERLAPPED,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            h_instance,
            std::ptr::null_mut(),
        );
        assert!(!hwnd.is_null());
        SetWindowLongPtrW(hwnd, GWL_STYLE, (WS_VISIBLE | WS_POPUP) as isize);
        hwnd
    }

    unsafe fn verificar_suprimida(hwnd: *mut c_void) {
        let mut after = win::Rect::default();
        GetWindowRect(hwnd, &mut after);
        assert_eq!(after.right - after.left, 0, "largura residual: {after:?}");
        assert_eq!(after.bottom - after.top, 0, "altura residual: {after:?}");
        assert_ne!(IsWindowVisible(hwnd), 0);

        let mut key: u32 = 0;
        let mut alpha: u8 = 255;
        let mut flags: u32 = 0;
        assert_ne!(
            GetLayeredWindowAttributes(hwnd, &mut key, &mut alpha, &mut flags),
            0
        );
        assert_eq!(alpha, 0);
        assert_eq!(flags, win::LWA_ALPHA);

        let mut corner: u32 = 0;
        let hr = DwmGetWindowAttribute(
            hwnd,
            win::DWMWA_WINDOW_CORNER_PREFERENCE,
            &mut corner as *mut _ as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        );
        if hr == 0 {
            assert_eq!(corner, win::DWMWCP_DONOTROUND);
        }
    }

    #[test]
    fn suprime_janelas_auxiliares_tao_e_single_instance() {
        let id = "com.pugotilab.pugoticloud";
        unsafe {
            let h_tao = criar_janela_auxiliar(win::TAO_EVENT_TARGET_CLASS);
            let h_si = criar_janela_auxiliar(&format!("{id}-sic"));

            let updated = hide_helper_windows(id);
            assert!(updated >= 2, "esperava >=2 janelas auxiliares, obteve {updated}");

            verificar_suprimida(h_tao);
            verificar_suprimida(h_si);

            DestroyWindow(h_tao);
            DestroyWindow(h_si);
        }
    }
}
