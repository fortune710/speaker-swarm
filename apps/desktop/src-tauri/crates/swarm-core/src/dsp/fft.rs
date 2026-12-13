use crate::CoreError;

/// In-place radix-2 FFT with precomputed twiddles (port of dsp/fft.ts).
pub struct Fft {
    pub size: usize,
    cos: Vec<f64>,
    sin: Vec<f64>,
    bit_rev: Vec<u32>,
}

impl Fft {
    pub fn new(size: usize) -> Result<Self, CoreError> {
        if size < 2 || (size & (size - 1)) != 0 {
            return Err(CoreError::FftSize);
        }
        let mut cos = vec![0.0; size / 2];
        let mut sin = vec![0.0; size / 2];
        for i in 0..size / 2 {
            let angle = (-2.0 * std::f64::consts::PI * i as f64) / size as f64;
            cos[i] = angle.cos();
            sin[i] = angle.sin();
        }
        let mut bit_rev = vec![0u32; size];
        let mut j = 0usize;
        for slot in bit_rev.iter_mut() {
            *slot = j as u32;
            let mut bit = size >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
        }
        Ok(Self {
            size,
            cos,
            sin,
            bit_rev,
        })
    }

    pub fn forward(&self, re: &mut [f64], im: &mut [f64]) {
        self.transform(re, im, false);
    }

    pub fn inverse(&self, re: &mut [f64], im: &mut [f64]) {
        self.transform(re, im, true);
        let n = self.size as f64;
        for i in 0..self.size {
            re[i] /= n;
            im[i] /= n;
        }
    }

    fn transform(&self, re: &mut [f64], im: &mut [f64], inverse: bool) {
        let n = self.size;
        for i in 0..n {
            let j = self.bit_rev[i] as usize;
            if j > i {
                re.swap(i, j);
                im.swap(i, j);
            }
        }
        let mut len = 2;
        while len <= n {
            let half = len >> 1;
            let table_step = n / len;
            let mut i = 0;
            while i < n {
                for j in 0..half {
                    let t_idx = j * table_step;
                    let cos = self.cos[t_idx];
                    let sin = if inverse {
                        -self.sin[t_idx]
                    } else {
                        self.sin[t_idx]
                    };
                    let (ur, ui) = (re[i + j], im[i + j]);
                    let (vr, vi) = (re[i + j + half], im[i + j + half]);
                    let tr = vr * cos - vi * sin;
                    let ti = vr * sin + vi * cos;
                    re[i + j] = ur + tr;
                    im[i + j] = ui + ti;
                    re[i + j + half] = ur - tr;
                    im[i + j + half] = ui - ti;
                }
                i += len;
            }
            len <<= 1;
        }
    }
}

/// Next power of two >= n
pub fn next_pow2(n: usize) -> usize {
    let mut p = 1;
    while p < n {
        p <<= 1;
    }
    p
}
