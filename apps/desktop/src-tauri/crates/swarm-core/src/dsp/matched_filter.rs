use super::fft::{next_pow2, Fft};
use crate::CoreError;

/// Frequency-domain matched filter: corr = IFFT(FFT(x) * conj(FFT(template))).
pub struct MatchedFilter {
    pub fft_size: usize,
    fft: Fft,
    hop: usize,
    tpl_re: Vec<f64>,
    tpl_im: Vec<f64>,
    x_re: Vec<f64>,
    x_im: Vec<f64>,
    overlap: Vec<f64>,
    corr: Vec<f64>,
    template: Vec<f32>,
}

impl MatchedFilter {
    pub fn new(template: &[f32], fft_size: Option<usize>) -> Result<Self, CoreError> {
        let min_size = next_pow2(template.len() * 2);
        let size = fft_size.unwrap_or(min_size);
        if size < min_size {
            return Err(CoreError::FftTooSmall);
        }
        let fft = Fft::new(size)?;
        let hop = size - template.len() + 1;
        let mut tpl_re = vec![0.0; size];
        let mut tpl_im = vec![0.0; size];
        for (i, v) in template.iter().enumerate() {
            tpl_re[i] = *v as f64;
        }
        fft.forward(&mut tpl_re, &mut tpl_im);
        Ok(Self {
            fft_size: size,
            fft,
            hop,
            tpl_re,
            tpl_im,
            x_re: vec![0.0; size],
            x_im: vec![0.0; size],
            overlap: vec![0.0; template.len().saturating_sub(1)],
            corr: vec![0.0; hop],
            template: template.to_vec(),
        })
    }

    pub fn hop(&self) -> usize {
        self.hop
    }

    /// Overlap-save block process.
    pub fn process(&mut self, block: &[f32]) -> Result<&[f64], CoreError> {
        if block.len() != self.hop {
            return Err(CoreError::BlockLength(self.hop));
        }
        let ol = self.overlap.len();
        self.x_re.fill(0.0);
        self.x_im.fill(0.0);
        self.x_re[..ol].copy_from_slice(&self.overlap);
        for (i, v) in block.iter().enumerate() {
            self.x_re[ol + i] = *v as f64;
        }
        for i in 0..ol {
            self.overlap[i] = self.x_re[self.hop + i];
        }
        self.fft.forward(&mut self.x_re, &mut self.x_im);
        for i in 0..self.fft_size {
            let (ar, ai) = (self.x_re[i], self.x_im[i]);
            let (br, bi) = (self.tpl_re[i], self.tpl_im[i]);
            self.x_re[i] = ar * br + ai * bi;
            self.x_im[i] = ai * br - ar * bi;
        }
        self.fft.inverse(&mut self.x_re, &mut self.x_im);
        self.corr.copy_from_slice(&self.x_re[..self.hop]);
        Ok(&self.corr)
    }

    /// Full-signal cross-correlation; peak index ≈ delay samples.
    pub fn correlate_full(&self, signal: &[f32]) -> Vec<f64> {
        let n = next_pow2(signal.len() + self.template.len());
        let fft = Fft::new(n).expect("power of two");
        let mut xr = vec![0.0; n];
        let mut xi = vec![0.0; n];
        let mut tr = vec![0.0; n];
        let mut ti = vec![0.0; n];
        for (i, v) in signal.iter().enumerate() {
            xr[i] = *v as f64;
        }
        for (i, v) in self.template.iter().enumerate() {
            tr[i] = *v as f64;
        }
        fft.forward(&mut xr, &mut xi);
        fft.forward(&mut tr, &mut ti);
        for i in 0..n {
            let (ar, ai) = (xr[i], xi[i]);
            let (br, bi) = (tr[i], ti[i]);
            xr[i] = ar * br + ai * bi;
            xi[i] = ai * br - ar * bi;
        }
        fft.inverse(&mut xr, &mut xi);
        xr.truncate(signal.len());
        xr
    }

    pub fn reset(&mut self) {
        self.overlap.fill(0.0);
    }
}

pub fn correlate_golay(signal: &[f32], a: &[f32], b: &[f32]) -> Vec<f64> {
    let ca = MatchedFilter::new(a, None)
        .expect("golay a")
        .correlate_full(signal);
    let cb = MatchedFilter::new(b, None)
        .expect("golay b")
        .correlate_full(signal);
    ca.iter().zip(cb.iter()).map(|(x, y)| x + y).collect()
}
